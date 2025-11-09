const socket = io();

const state = {
    clientId: ensureClientId(),
    nicknameSet: false,
    nickname: "",
    currentRoom: "Lobby",
    currentRoomInfo: { roomName: "Lobby", isPrivate: false, ownerNickname: "System", isOwner: false },
    rooms: [],
    roomUsers: []
};

const elements = {
    nicknameForm: document.getElementById("nickname-form"),
    nicknameInput: document.getElementById("nickname-input"),
    nicknameState: document.getElementById("nickname-state"),
    createRoomForm: document.getElementById("create-room-form"),
    roomNameInput: document.getElementById("room-name-input"),
    privateToggle: document.getElementById("private-room-toggle"),
    roomPasswordInput: document.getElementById("room-password-input"),
    joinRoomForm: document.getElementById("join-room-form"),
    joinRoomInput: document.getElementById("join-room-input"),
    joinPasswordInput: document.getElementById("join-password-input"),
    roomsList: document.getElementById("rooms-list"),
    currentRoomName: document.getElementById("current-room-name"),
    currentRoomMeta: document.getElementById("current-room-meta"),
    roomStatus: document.getElementById("room-status"),
    roomUsersList: document.getElementById("room-users-list"),
    leaveRoomButton: document.getElementById("leave-room-button"),
    systemLog: document.getElementById("system-log")
};

boot();

function boot() {
    initListeners();
    renderRoomsList();
    renderRoomUsers();
    updateRoomHeader();
    setRoomStatus("Choose a nickname to get started.", "info");
}

socket.on("rooms:update", (rooms) => {
    state.rooms = Array.isArray(rooms) ? rooms : [];
    renderRoomsList();
});

socket.on("room:joined", (info = {}) => {
    state.currentRoom = info.roomName;
    state.currentRoomInfo = info;
    setRoomStatus(
        info.isOwner
            ? "You created this room. Kick and ban controls are enabled."
            : "Only creators can kick or ban users.",
        "info"
    );
    updateRoomHeader();
    renderRoomsList();
    pushLog(`Joined room ${info.roomName}.`, "success");
});

socket.on("room:users", (payload) => {
    if (!payload || payload.roomName !== state.currentRoom) return;
    state.roomUsers = Array.isArray(payload.users) ? payload.users : [];
    renderRoomUsers();
});

socket.on("room:kicked", (payload) => {
    const seconds = payload?.durationSeconds || 0;
    pushLog(`You were kicked from ${payload?.roomName || "this room"} for ${seconds} seconds.`, "warn");
    setRoomStatus(`Kicked for ${seconds} seconds.`, "warn");
});

socket.on("room:banned", (payload) => {
    pushLog(`You were banned from ${payload?.roomName || "this room"}.`, "error");
    setRoomStatus("You were banned by the room creator.", "error");
});

socket.on("connect_error", (err) => {
    pushLog(`Connection error: ${err.message}`, "error");
});

socket.io.on("reconnect", () => pushLog("Reconnected to server.", "success"));
socket.io.on("reconnect_attempt", () => pushLog("Attempting to reconnect...", "warn"));

function ensureClientId() {
    const key = "module6-chat-client-id";
    let existing = localStorage.getItem(key);
    if (!existing) {
        const canUseCrypto = typeof window.crypto !== "undefined" && typeof window.crypto.randomUUID === "function";
        existing = canUseCrypto ? window.crypto.randomUUID() : `client-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        localStorage.setItem(key, existing);
    }
    return existing;
}

function initListeners() {
    elements.nicknameForm.addEventListener("submit", handleNicknameSubmit);
    elements.createRoomForm.addEventListener("submit", handleCreateRoom);
    elements.joinRoomForm.addEventListener("submit", handleJoinRoom);
    elements.leaveRoomButton.addEventListener("click", handleLeaveRoom);
    elements.roomsList.addEventListener("click", handleRoomListClick);
    elements.roomUsersList.addEventListener("click", handleUserAction);
    elements.privateToggle.addEventListener("change", () => {
        const usePassword = elements.privateToggle.checked;
        elements.roomPasswordInput.disabled = !usePassword;
        if (!usePassword) elements.roomPasswordInput.value = "";
    });
    elements.roomPasswordInput.disabled = true;
}

function handleNicknameSubmit(event) {
    event.preventDefault();
    const nickname = elements.nicknameInput.value.trim();
    if (!nickname) {
        pushLog("Nickname cannot be empty.", "error");
        return;
    }
    socket.emit("user:setNickname", { nickname, clientId: state.clientId }, (response) => {
        if (!response?.ok) {
            pushLog(response?.error || "Unable to set nickname.", "error");
            return;
        }
        state.nicknameSet = true;
        state.nickname = nickname;
        elements.nicknameInput.disabled = true;
        elements.nicknameForm.querySelector("button").disabled = true;
        elements.nicknameState.textContent = `Signed in as ${nickname}.`;
        pushLog(`Nickname set to ${nickname}.`, "success");
        renderRoomsList();
    });
}

function handleCreateRoom(event) {
    event.preventDefault();
    if (!requireNickname()) return;
    const roomName = elements.roomNameInput.value.trim();
    const isPrivate = elements.privateToggle.checked;
    const password = elements.roomPasswordInput.value;
    if (!roomName) {
        pushLog("Room name is required.", "error");
        return;
    }
    socket.emit("room:create", { roomName, isPrivate, password }, (response) => {
        if (!response?.ok) {
            pushLog(response?.error || "Room creation failed.", "error");
            return;
        }
        elements.roomNameInput.value = "";
        elements.privateToggle.checked = false;
        elements.roomPasswordInput.value = "";
        elements.roomPasswordInput.disabled = true;
        pushLog(`Room ${roomName} created.`, "success");
    });
}

function handleJoinRoom(event) {
    event.preventDefault();
    if (!requireNickname()) return;
    const roomName = elements.joinRoomInput.value.trim();
    const password = elements.joinPasswordInput.value;
    if (!roomName) {
        pushLog("Room name is required to join.", "error");
        return;
    }
    joinRoomByName(roomName, password, true);
}

function handleRoomListClick(event) {
    const button = event.target.closest("button[data-room]");
    if (!button) return;
    if (!requireNickname()) return;
    const roomName = button.dataset.room;
    if (!roomName || roomName === state.currentRoom) return;
    const target = state.rooms.find((room) => room.name === roomName);
    let password = "";
    if (target?.isPrivate) {
        password = window.prompt(`Enter password for ${roomName}`) || "";
    }
    joinRoomByName(roomName, password, false);
}

function handleLeaveRoom() {
    if (state.currentRoom === "Lobby") {
        setRoomStatus("Already in the Lobby.", "info");
        return;
    }
    socket.emit("room:leave", (response) => {
        if (!response?.ok) {
            pushLog(response?.error || "Unable to leave room.", "error");
            return;
        }
        pushLog("Returned to Lobby.", "success");
    });
}

function handleUserAction(event) {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    if (!state.currentRoomInfo.isOwner) {
        pushLog("Only room creators can manage users.", "error");
        return;
    }
    const action = button.dataset.action;
    const targetNickname = button.dataset.target;
    if (!targetNickname) return;

    if (action === "kick") {
        const durationText = window.prompt("Kick duration in seconds (10-600)", "60");
        if (durationText === null) return;
        const durationSeconds = Number(durationText);
        socket.emit("room:kick", { roomName: state.currentRoom, targetNickname, durationSeconds }, (response) => {
            if (!response?.ok) {
                pushLog(response?.error || "Kick failed.", "error");
                return;
            }
            pushLog(`Kicked ${targetNickname} for ${durationSeconds || 60} seconds.`, "success");
        });
    }

    if (action === "ban") {
        const confirmed = window.confirm(`Permanently ban ${targetNickname} from ${state.currentRoom}?`);
        if (!confirmed) return;
        socket.emit("room:ban", { roomName: state.currentRoom, targetNickname }, (response) => {
            if (!response?.ok) {
                pushLog(response?.error || "Ban failed.", "error");
                return;
            }
            pushLog(`Banned ${targetNickname} from ${state.currentRoom}.`, "success");
        });
    }
}

function joinRoomByName(roomName, password, clearForm) {
    socket.emit("room:join", { roomName, password }, (response) => {
        if (!response?.ok) {
            pushLog(response?.error || "Unable to join room.", "error");
            return;
        }
        if (clearForm) {
            elements.joinRoomInput.value = "";
            elements.joinPasswordInput.value = "";
        }
    });
}

function requireNickname() {
    if (state.nicknameSet) return true;
    pushLog("Set a nickname first.", "error");
    elements.nicknameInput.focus();
    return false;
}

function setRoomStatus(message, type) {
    elements.roomStatus.textContent = message;
    elements.roomStatus.dataset.state = type;
}

function renderRoomsList() {
    elements.roomsList.innerHTML = "";
    if (!state.rooms.length) {
        const empty = document.createElement("li");
        empty.className = "rooms-list__item muted";
        empty.textContent = "No rooms created yet.";
        elements.roomsList.appendChild(empty);
        return;
    }
    const sorted = [...state.rooms].sort((a, b) => {
        if (a.name === "Lobby") return -1;
        if (b.name === "Lobby") return 1;
        return a.name.localeCompare(b.name);
    });
    for (const room of sorted) {
        const li = document.createElement("li");
        li.className = `rooms-list__item${room.name === state.currentRoom ? " is-active" : ""}`;

        const info = document.createElement("div");
        info.className = "room-info";

        const title = document.createElement("p");
        title.className = "room-name";
        title.textContent = `${room.name} ${room.isPrivate ? "[Private]" : "[Public]"}`;
        info.appendChild(title);

        const meta = document.createElement("p");
        meta.className = "muted small";
        meta.textContent = `Owner: ${room.ownerNickname || "Unknown"} | Users: ${room.memberCount}`;
        info.appendChild(meta);

        const button = document.createElement("button");
        button.type = "button";
        button.dataset.room = room.name;
        button.textContent = room.name === state.currentRoom ? "In room" : "Join";
        button.disabled = room.name === state.currentRoom || !state.nicknameSet;

        li.append(info, button);
        elements.roomsList.appendChild(li);
    }
}

function renderRoomUsers() {
    elements.roomUsersList.innerHTML = "";
    if (!state.roomUsers.length) {
        const empty = document.createElement("li");
        empty.className = "users-list__item muted";
        empty.textContent = "No users in this room yet.";
        elements.roomUsersList.appendChild(empty);
        return;
    }
    for (const user of state.roomUsers) {
        const li = document.createElement("li");
        li.className = "users-list__item";

        const label = document.createElement("span");
        label.className = "user-label";
        label.textContent = user.isOwner ? `${user.nickname} (creator)` : user.nickname;
        li.appendChild(label);

        if (state.currentRoomInfo.isOwner && !user.isOwner) {
            const actions = document.createElement("div");
            actions.className = "user-actions";

            const kickButton = document.createElement("button");
            kickButton.type = "button";
            kickButton.dataset.action = "kick";
            kickButton.dataset.target = user.nickname;
            kickButton.textContent = "Kick";

            const banButton = document.createElement("button");
            banButton.type = "button";
            banButton.dataset.action = "ban";
            banButton.dataset.target = user.nickname;
            banButton.textContent = "Ban";

            actions.append(kickButton, banButton);
            li.appendChild(actions);
        }

        elements.roomUsersList.appendChild(li);
    }
}

function updateRoomHeader() {
    const info = state.currentRoomInfo;
    elements.currentRoomName.textContent = info.roomName;
    const ownerText = info.ownerNickname ? `Owner: ${info.ownerNickname}` : "No owner";
    const visibility = info.isPrivate ? "Private room" : "Public room";
    elements.currentRoomMeta.textContent = `${ownerText} • ${visibility}`;
    elements.leaveRoomButton.disabled = info.roomName === "Lobby";
}

function pushLog(message, type = "info") {
    const entry = document.createElement("p");
    entry.className = `log-line ${type}`;
    const stamp = new Date().toLocaleTimeString();
    entry.textContent = `[${stamp}] ${message}`;
    elements.systemLog.prepend(entry);
    while (elements.systemLog.childElementCount > 50) {
        elements.systemLog.removeChild(elements.systemLog.lastElementChild);
    }
}
