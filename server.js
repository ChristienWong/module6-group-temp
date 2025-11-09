const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { RoomManager, LOBBY } = require("./src/roomManager");

const PORT = process.env.PORT || 3456;
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const manager = new RoomManager(io);

app.use(express.static(path.join(__dirname, "public")));

const ack = (fn, payload) => typeof fn === "function" && fn(payload);

const handlers = {
    "user:setNickname": (socket, { nickname, clientId }, cb) => {
        const nick = manager.normalizeText(nickname);
        const id = manager.normalizeText(clientId);
        
        if (!id || id.length < 8) return ack(cb, { ok: false, error: "Client id missing." });
        if (!nick || nick.length < 2 || nick.length > 24) {
            return ack(cb, { ok: false, error: "Nickname must be between 2 and 24 characters." });
        }
        if (manager.isNicknameTaken(nick)) {
            return ack(cb, { ok: false, error: "Nickname already taken." });
        }
        
        manager.registerUser(socket.id, nick, id);
        socket.data.nickname = nick;
        socket.data.identity = id;
        const result = manager.moveUserToRoom(socket, LOBBY);
        ack(cb, result.ok ? { ok: true } : { ok: false, error: result.error });
    },

    "room:create": (socket, { roomName, isPrivate, password }, cb) => {
        const user = manager.getUser(socket.id);
        if (!user) return ack(cb, { ok: false, error: "Set a nickname first." });
        
        const result = manager.createRoom({ roomName, isPrivate: Boolean(isPrivate), password, ownerUser: user });
        if (!result.ok) return ack(cb, { ok: false, error: result.error });
        
        const move = manager.moveUserToRoom(socket, result.room.name);
        ack(cb, move.ok ? { ok: true, room: manager.formatRoomSummary(result.room, user) } : { ok: false, error: move.error });
    },

    "room:join": (socket, { roomName, password }, cb) => {
        const user = manager.getUser(socket.id);
        if (!user) return ack(cb, { ok: false, error: "Set a nickname first." });
        
        const room = manager.getRoom(manager.normalizeText(roomName));
        if (!room) return ack(cb, { ok: false, error: "Room not found." });
        
        const ruleCheck = manager.enforceRoomEntry(room, user, password);
        if (!ruleCheck.ok) return ack(cb, { ok: false, error: ruleCheck.error });
        
        const move = manager.moveUserToRoom(socket, room.name);
        ack(cb, move.ok ? { ok: true, room: manager.formatRoomSummary(room, user) } : { ok: false, error: move.error });
    },

    "room:leave": (socket, _, cb) => {
        const result = manager.moveUserToRoom(socket, LOBBY);
        ack(cb, result.ok ? { ok: true } : { ok: false, error: result.error });
    },

    "room:kick": (socket, payload, cb) => {
        const durationSeconds = manager.clampKickSeconds(payload?.durationSeconds);
        ack(cb, manager.kickUser({
            actorSocketId: socket.id,
            roomName: payload?.roomName,
            targetNickname: payload?.targetNickname,
            durationSeconds
        }));
    },

    "room:ban": (socket, payload, cb) => {
        ack(cb, manager.banUser({
            actorSocketId: socket.id,
            roomName: payload?.roomName,
            targetNickname: payload?.targetNickname
        }));
    }
};

io.on("connection", (socket) => {
    socket.emit("rooms:update", manager.snapshotRooms());
    Object.entries(handlers).forEach(([event, handler]) => {
        socket.on(event, (payload, cb) => handler(socket, payload || {}, cb));
    });
    socket.on("disconnect", () => manager.handleDisconnect(socket.id));
});

server.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));