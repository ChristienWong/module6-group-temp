const crypto = require("crypto");

const LOBBY = "Lobby";
const DEFAULT_KICK_SECONDS = 60;
const MIN_KICK_SECONDS = 10;
const MAX_KICK_SECONDS = 600;

class RoomManager {
    constructor(io) {
        this.io = io;
        this.rooms = new Map();
        this.roomNameIndex = new Map();
        this.users = new Map();
        this.nicknameIndex = new Map();
        this.ensureLobbyRoom();
        this.emitRoomsUpdate();
    }

    normalizeText(value) {
        return (value || "").trim();
    }

    normalizeKey(value) {
        return this.normalizeText(value).toLowerCase();
    }

    hashPassword(value) {
        if (!value) return null;
        return crypto.createHash("sha256").update(value).digest("hex");
    }

    snapshotRooms() {
        return Array.from(this.rooms.values()).map((room) => ({
            name: room.name,
            isPrivate: room.isPrivate,
            memberCount: room.members.size,
            ownerNickname: room.ownerNickname
        }));
    }

    isNicknameTaken(nickname) {
        return this.nicknameIndex.has(this.normalizeKey(nickname));
    }

    registerUser(socketId, nickname, identity) {
        const record = { nickname, roomName: null, identity };
        this.users.set(socketId, record);
        this.nicknameIndex.set(this.normalizeKey(nickname), socketId);
        return record;
    }

    removeUser(socketId) {
        const user = this.users.get(socketId);
        if (!user) return null;
        this.nicknameIndex.delete(this.normalizeKey(user.nickname));
        this.users.delete(socketId);
        return user;
    }

    getUser(socketId) {
        return this.users.get(socketId) || null;
    }

    getRoom(roomName) {
        const canonical = this.roomNameIndex.get(this.normalizeKey(roomName));
        if (!canonical) return null;
        return this.rooms.get(canonical) || null;
    }

    createRoom({ roomName, isPrivate, password, ownerUser }) {
        const name = this.normalizeText(roomName);
        if (!name || name.length < 2 || name.length > 32) {
            return { ok: false, error: "Room name must be 2-32 characters." };
        }
        if (this.getRoom(name)) {
            return { ok: false, error: "Room already exists." };
        }
        if (isPrivate && !password) {
            return { ok: false, error: "Private rooms require a password." };
        }
        const room = {
            name,
            ownerNickname: ownerUser.nickname,
            ownerIdentity: ownerUser.identity,
            isPrivate: Boolean(isPrivate),
            passwordHash: isPrivate ? this.hashPassword(password) : null,
            members: new Set(),
            bannedIdentities: new Set(),
            kickedUntil: new Map()
        };
        this.rooms.set(room.name, room);
        this.roomNameIndex.set(this.normalizeKey(room.name), room.name);
        this.emitRoomsUpdate();
        return { ok: true, room };
    }

    enforceRoomEntry(room, user, passwordAttempt) {
        if (!room || !user) return { ok: false, error: "Room unavailable." };
        if (room.bannedIdentities.has(user.identity)) {
            return { ok: false, error: "You are banned from this room." };
        }
        const kickExpiry = room.kickedUntil.get(user.identity);
        if (kickExpiry) {
            if (kickExpiry > Date.now()) {
                const secondsLeft = Math.ceil((kickExpiry - Date.now()) / 1000);
                return { ok: false, error: `You were kicked. Try again in ${secondsLeft} seconds.` };
            }
            room.kickedUntil.delete(user.identity);
        }
        if (room.isPrivate) {
            const hashedAttempt = this.hashPassword(passwordAttempt || "");
            if (!passwordAttempt || hashedAttempt !== room.passwordHash) {
                return { ok: false, error: "Incorrect password for private room." };
            }
        }
        return { ok: true };
    }

    moveUserToRoom(socket, targetRoomName) {
        const user = this.getUser(socket.id);
        const room = this.getRoom(targetRoomName);
        if (!user || !room) return { ok: false, error: "Room not found." };
        const previousRoomName = user.roomName;
        if (previousRoomName === room.name) return { ok: true, room };

        if (previousRoomName) {
            const previousRoom = this.getRoom(previousRoomName);
            if (previousRoom) {
                previousRoom.members.delete(socket.id);
                socket.leave(previousRoom.name);
                this.emitRoomUsers(previousRoom.name);
            }
        }

        room.members.add(socket.id);
        user.roomName = room.name;
        socket.join(room.name);
        this.emitRoomUsers(room.name);
        this.emitRoomsUpdate();
        socket.emit("room:joined", this.formatRoomSummary(room, user));
        return { ok: true, room };
    }

    kickUser({ actorSocketId, roomName, targetNickname, durationSeconds }) {
        const actor = this.getUser(actorSocketId);
        if (!actor) return { ok: false, error: "You must be signed in." };
        const room = this.getRoom(roomName);
        if (!room) return { ok: false, error: "Room not found." };
        if (!room.ownerIdentity || room.ownerIdentity !== actor.identity) {
            return { ok: false, error: "Only the room creator can kick users." };
        }
        const targetSocket = this.findSocketByNickname(targetNickname);
        if (!targetSocket) return { ok: false, error: "User not found." };
        const targetUser = this.getUser(targetSocket.id);
        if (!targetUser || targetUser.roomName !== room.name) {
            return { ok: false, error: "User is not in this room." };
        }
        if (targetUser.identity === room.ownerIdentity) {
            return { ok: false, error: "Cannot kick the room creator." };
        }
        const seconds = this.clampKickSeconds(durationSeconds);
        room.kickedUntil.set(targetUser.identity, Date.now() + seconds * 1000);
        this.moveUserToRoom(targetSocket, LOBBY);
        targetSocket.emit("room:kicked", { roomName: room.name, durationSeconds: seconds });
        return { ok: true };
    }

    banUser({ actorSocketId, roomName, targetNickname }) {
        const actor = this.getUser(actorSocketId);
        if (!actor) return { ok: false, error: "You must be signed in." };
        const room = this.getRoom(roomName);
        if (!room) return { ok: false, error: "Room not found." };
        if (!room.ownerIdentity || room.ownerIdentity !== actor.identity) {
            return { ok: false, error: "Only the room creator can ban users." };
        }
        const targetSocket = this.findSocketByNickname(targetNickname);
        if (!targetSocket) return { ok: false, error: "User not found." };
        const targetUser = this.getUser(targetSocket.id);
        if (!targetUser || targetUser.roomName !== room.name) {
            return { ok: false, error: "User is not in this room." };
        }
        if (targetUser.identity === room.ownerIdentity) {
            return { ok: false, error: "Cannot ban the room creator." };
        }
        room.bannedIdentities.add(targetUser.identity);
        this.moveUserToRoom(targetSocket, LOBBY);
        targetSocket.emit("room:banned", { roomName: room.name });
        return { ok: true };
    }

    handleDisconnect(socketId) {
        const user = this.removeUser(socketId);
        if (!user) return;
        const room = this.getRoom(user.roomName);
        if (room) {
            room.members.delete(socketId);
            this.emitRoomUsers(room.name);
            this.emitRoomsUpdate();
        }
    }

    formatRoomSummary(room, user) {
        return {
            roomName: room.name,
            isPrivate: room.isPrivate,
            ownerNickname: room.ownerNickname,
            isOwner: Boolean(user && room.ownerIdentity && user.identity === room.ownerIdentity)
        };
    }

    emitRoomsUpdate() {
        this.io.emit("rooms:update", this.snapshotRooms());
    }

    emitRoomUsers(roomName) {
        const room = this.getRoom(roomName);
        if (!room) return;
        const payload = [];
        for (const socketId of room.members) {
            const user = this.users.get(socketId);
            if (!user) continue;
            payload.push({
                nickname: user.nickname,
                isOwner: Boolean(room.ownerIdentity && user.identity === room.ownerIdentity)
            });
        }
        this.io.to(room.name).emit("room:users", {
            roomName: room.name,
            users: payload,
            ownerNickname: room.ownerNickname
        });
    }

    clampKickSeconds(value) {
        const numeric = Number(value);
        if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_KICK_SECONDS;
        return Math.max(MIN_KICK_SECONDS, Math.min(MAX_KICK_SECONDS, Math.round(numeric)));
    }

    findSocketByNickname(nickname) {
        if (!nickname) return null;
        const socketId = this.nicknameIndex.get(this.normalizeKey(nickname));
        if (!socketId) return null;
        return this.io.sockets.sockets.get(socketId) || null;
    }

    ensureLobbyRoom() {
        if (this.rooms.has(LOBBY)) return;
        const lobby = {
            name: LOBBY,
            ownerNickname: "System",
            ownerIdentity: null,
            isPrivate: false,
            passwordHash: null,
            members: new Set(),
            bannedIdentities: new Set(),
            kickedUntil: new Map()
        };
        this.rooms.set(lobby.name, lobby);
        this.roomNameIndex.set(this.normalizeKey(lobby.name), lobby.name);
    }
}

module.exports = {
    RoomManager,
    LOBBY
};
