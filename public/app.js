const $ = (id) => document.getElementById(id);

const store = {
  get(roomId) {
    try {
      return JSON.parse(localStorage.getItem(`gd:${roomId}`) || "null");
    } catch { return null; }
  },
  set(roomId, data) {
    localStorage.setItem(`gd:${roomId}`, JSON.stringify(data));
  },
  drop(roomId) {
    localStorage.removeItem(`gd:${roomId}`);
  },
};

const profile = {
  get() {
    try {
      return JSON.parse(localStorage.getItem("gd:profile") || "null") || {};
    } catch { return {}; }
  },
  set(p) {
    localStorage.setItem("gd:profile", JSON.stringify(p));
  },
};

let socket = null;
let me = { roomId: null, memberId: null, isHost: false };
let latest = null;
let updateTimer = null;

const show = (el) => el.classList.remove("hidden");
const hide = (el) => el.classList.add("hidden");
const isEmailValid = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const hashCode = () =>
  location.hash.length > 1 ? location.hash.slice(1).toUpperCase() : "";

const canShare = !!navigator.share && matchMedia("(pointer: coarse)").matches;
const inviteLabel = canShare ? "Share invite" : "Copy invite";
$("copyLinkText").textContent = inviteLabel;

let toastTimer = null;
function toast(msg, { error = false } = {}) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("error", error);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

// Two-tap confirm: the first tap arms the button, the second runs the action.
function confirmTap(btn, armedLabel, labelEl = btn) {
  if (btn.dataset.armed) {
    disarm(btn, labelEl);
    return true;
  }
  btn.dataset.armed = "1";
  btn.dataset.label = labelEl.textContent;
  labelEl.textContent = armedLabel;
  btn.classList.add("confirm");
  btn._disarm = setTimeout(() => disarm(btn, labelEl), 3000);
  return false;
}
function disarm(btn, labelEl = btn) {
  if (!btn.dataset.armed) return;
  clearTimeout(btn._disarm);
  labelEl.textContent = btn.dataset.label;
  delete btn.dataset.armed;
  btn.classList.remove("confirm");
}

function lobbyError(msg) {
  $("lobbyErr").textContent = msg;
}

function applyHashMode() {
  const code = hashCode();
  const p = profile.get();
  if (p.name && !$("name").value) $("name").value = p.name;
  if (p.email && !$("email").value) $("email").value = p.email;
  lobbyError("");

  if (code && !socket && store.get(code)?.memberId) {
    // Returning member: skip the join screen and rejoin with stored identity.
    enterRoom(code);
    return;
  }

  const joining = !!code;
  $("createBlock").classList.toggle("hidden", joining);
  $("joinBlock").classList.toggle("hidden", !joining);
  $("lobbyTagline").classList.toggle("hidden", joining);
  $("joinBanner").classList.toggle("hidden", !joining);
  if (joining) {
    $("joinBannerCode").textContent = code;
    $("joinCode").value = code;
    setTimeout(() => {
      if (!$("name").value) $("name").focus();
      else if (!$("email").value) $("email").focus();
    }, 50);
  }
  syncLobbyEmailVisibility();
}

async function createRoom() {
  const name = $("name").value.trim();
  const email = $("email").value.trim();
  const occasion = $("occasion").value.trim();
  const collectEmails = $("collectEmails").checked;
  if (!name) { lobbyError("Add your name first."); $("name").focus(); return; }
  if (collectEmails && !isEmailValid(email)) {
    lobbyError("Add a valid email."); $("email").focus(); return;
  }
  profile.set({ name, email });

  $("create").disabled = true;
  try {
    const res = await fetch("/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, occasion, collectEmails }),
    });
    if (!res.ok) throw new Error();
    const { roomId, hostId, hostToken } = await res.json();
    store.set(roomId, { memberId: hostId, hostToken });
    enterRoom(roomId, { name, email });
    history.replaceState(null, "", `#${roomId}`);
  } catch {
    lobbyError("Couldn't start a draw. Try again.");
  } finally {
    $("create").disabled = false;
  }
}

function joinRoom(codeOverride) {
  const code = (codeOverride || $("joinCode").value).trim().toUpperCase();
  const name = $("name").value.trim();
  const email = $("email").value.trim();
  if (!code) { lobbyError("Enter a draw code."); $("joinCode").focus(); return; }
  if (!name) { lobbyError("Add your name first."); $("name").focus(); return; }
  // The room's email setting is unknown until we connect, so email is optional here.
  if (email && !isEmailValid(email)) { lobbyError("That email doesn't look right."); return; }
  profile.set({ name, email });
  enterRoom(code, { name, email });
  history.replaceState(null, "", `#${code}`);
}

function leaveRoom(msg) {
  if (socket) { socket.removeAllListeners(); socket.disconnect(); socket = null; }
  latest = null;
  hide($("room"));
  show($("lobby"));
  history.replaceState(null, "", location.pathname);
  applyHashMode();
  if (msg) lobbyError(msg);
}

function enterRoom(roomId, { name, email } = {}) {
  lobbyError("");
  const saved = store.get(roomId) || {};
  me = { roomId, memberId: saved.memberId || null, isHost: false };

  let entered = false;
  socket = io();

  const doJoin = () => {
    // On reconnect, send what's in the room form so a stale lobby value never overwrites an edit.
    const payload = entered
      ? { name: $("myName").value.trim(), email: $("myEmail").value.trim() }
      : { name, email };
    socket.emit(
      "join",
      { roomId, ...payload, memberId: me.memberId, hostToken: saved.hostToken },
      (resp) => {
        if (resp?.error) {
          if (!entered) {
            store.drop(roomId);
            leaveRoom(resp.error === "room not found"
              ? `No draw found for ${roomId}.`
              : resp.error);
          }
          return;
        }
        me.memberId = resp.memberId;
        me.isHost = !!resp.isHost;
        store.set(roomId, { memberId: resp.memberId, hostToken: saved.hostToken });
        if (!entered) {
          entered = true;
          hide($("lobby"));
          show($("room"));
          $("roomId").textContent = roomId;
          $("myName").value = resp.name ?? "";
          $("myEmail").value = resp.email ?? "";
          $("hostRow").classList.toggle("hidden", !me.isHost);
          $("skipDrawRow").classList.toggle("hidden", !me.isHost);
        }
      }
    );
  };

  socket.on("connect", doJoin);
  socket.on("state", (s) => { latest = s; render(); });
  socket.on("kicked", () => {
    store.drop(roomId);
    leaveRoom("The host removed you from this draw.");
  });
}

function setInputIfIdle(input, value) {
  if (document.activeElement !== input && input.value !== value) input.value = value;
}

function render() {
  if (!latest) return;
  const s = latest;
  const drawn = s.state === "drawn";
  const collectEmails = s.collectEmails !== false;
  const meMember = s.members.find((m) => m.id === me.memberId);

  $("room").classList.toggle("drawn", drawn);
  $("ticketLabel").textContent = s.occasion || "Draw code";

  const inDraw = s.members.filter((m) => !m.skipDraw);
  const readyCount = inDraw.filter((m) => m.ready).length;
  $("counts").textContent = drawn
    ? `${inDraw.length} in the draw`
    : `${readyCount}/${inDraw.length} ready`;
  $("readyBar").style.width = inDraw.length
    ? `${Math.round((readyCount / inDraw.length) * 100)}%`
    : "0%";

  if (meMember) {
    setInputIfIdle($("myName"), meMember.name);
    const skip = !!meMember.skipDraw;
    $("myEmailField").classList.toggle("hidden", !collectEmails || skip);
    if (me.isHost) $("skipDraw").checked = skip;
    const needs = !meMember.ready && !skip;
    $("myName").classList.toggle("needs", needs && !$("myName").value.trim());
    $("myEmail").classList.toggle(
      "needs",
      needs && collectEmails && !isEmailValid($("myEmail").value.trim())
    );
  }

  $("myInfo").classList.toggle("hidden", drawn);
  const result = $("result");
  if (drawn && meMember) {
    show(result);
    if (s.yourPick) {
      $("pickLabel").textContent = "You're giving to";
      $("pickName").textContent = s.yourPick.name;
      $("pickDetail").textContent = collectEmails ? "We emailed you too." : "Only shown here, so remember it.";
    } else if (meMember.skipDraw) {
      $("pickLabel").textContent = "Names are drawn";
      $("pickName").textContent = "All set";
      $("pickDetail").textContent = "You sat this one out.";
    } else {
      $("pickLabel").textContent = "Names are drawn";
      $("pickName").textContent = "Missed it";
      $("pickDetail").textContent = "You weren't ready in time. Ask the host to redraw.";
    }
  } else {
    hide(result);
  }

  if (me.isHost) {
    $("resetBtn").classList.toggle("hidden", !drawn);
    $("drawBtn").classList.toggle("hidden", drawn);
    const short = Math.max(0, 2 - readyCount);
    $("drawBtn").disabled = short > 0;
    if (!$("drawBtn").dataset.armed) {
      $("drawBtnText").textContent = short > 0
        ? `Need ${short} more ready`
        : (readyCount < inDraw.length ? `Draw ${readyCount} names` : "Draw names");
    }
  }

  const ul = $("members");
  const frag = document.createDocumentFragment();
  s.members.forEach((m, i) => {
    const li = document.createElement("li");
    if (m.skipDraw) li.classList.add("skip");
    else if (m.ready) li.classList.add("ready");
    const tags = [];
    if (m.id === me.memberId) tags.push(`<span class="you-tag">you</span>`);
    if (m.isHost) tags.push(`<span class="host-tag">host</span>`);
    const status = m.skipDraw ? "Sitting out" : (m.ready ? "Ready" : "Needs info");
    const kick = me.isHost && !m.isHost && !drawn
      ? `<button class="kick-btn" data-id="${m.id}" aria-label="Remove ${escapeHtml(m.name || "member")}"><svg><use href="#i-x"/></svg></button>`
      : "";
    const initial = (m.name || "?").trim().charAt(0).toUpperCase() || "?";
    li.innerHTML = `
      <span class="avatar a${i % 5}" aria-hidden="true">${escapeHtml(initial)}</span>
      <div class="m-body">
        <div class="m-name"><span class="m-text">${escapeHtml(m.name || "…")}</span>${tags.join("")}</div>
        <div class="m-status">${status}</div>
      </div>
      ${kick}
    `;
    li.dataset.id = m.id;
    frag.appendChild(li);
  });
  // Rebuild only when the list changed, so member cards don't replay their entry animation.
  const sig = JSON.stringify(s.members.map((m) => [m.id, m.name, m.ready, m.skipDraw])) + drawn + me.isHost;
  if (ul.dataset.sig !== sig) {
    ul.dataset.sig = sig;
    const known = new Set([...ul.children].map((li) => li.dataset.id));
    ul.replaceChildren(frag);
    for (const li of ul.children) if (known.has(li.dataset.id)) li.classList.add("still");
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function scheduleMyInfoUpdate(immediate = false) {
  clearTimeout(updateTimer);
  const fire = () => {
    if (!socket) return;
    const name = $("myName").value.trim();
    const email = $("myEmail").value.trim();
    profile.set({ name, email });
    const payload = { name, email };
    if (me.isHost) payload.skipDraw = $("skipDraw").checked;
    socket.emit("update", payload, (r) => {
      if (r?.error === "removed") leaveRoom("The host removed you from this draw.");
      else if (r?.error) toast(r.error, { error: true });
    });
  };
  if (immediate) fire();
  else updateTimer = setTimeout(fire, 300);
}

// Creating a draw needs the host's email only if picks go out by email.
function syncLobbyEmailVisibility() {
  const inJoinMode = !$("joinBlock").classList.contains("hidden");
  $("emailField").classList.toggle("hidden", !inJoinMode && !$("collectEmails").checked);
}

$("collectEmails").addEventListener("change", syncLobbyEmailVisibility);
$("create").addEventListener("click", createRoom);
$("joinForm").addEventListener("submit", (e) => { e.preventDefault(); joinRoom(); });
$("joinHash").addEventListener("click", () => joinRoom(hashCode()));
$("backToMain").addEventListener("click", () => {
  history.replaceState(null, "", location.pathname);
  applyHashMode();
});
window.addEventListener("hashchange", () => { if (!socket) applyHashMode(); });

for (const id of ["name", "email", "occasion"]) {
  $(id).addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (hashCode()) joinRoom(hashCode());
    else createRoom();
  });
}
$("joinCode").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
});

for (const id of ["myName", "myEmail"]) {
  $(id).addEventListener("input", () => scheduleMyInfoUpdate());
  $(id).addEventListener("blur", () => scheduleMyInfoUpdate(true));
}
$("skipDraw").addEventListener("change", () => {
  $("myEmailField").classList.toggle("hidden", $("skipDraw").checked);
  scheduleMyInfoUpdate(true);
});

$("drawBtn").addEventListener("click", () => {
  const btn = $("drawBtn");
  btn.disabled = true;
  socket.emit("draw", {}, (r) => {
    btn.disabled = false;
    if (r?.error) { toast(r.error, { error: true }); render(); return; }
    if (r?.emailErrors?.length) {
      toast(`Drawn, but emails failed for ${r.emailErrors.join(", ")}`, { error: true });
    } else if (latest?.collectEmails !== false) {
      toast("Names drawn. Emails are on the way.");
    } else {
      toast("Names drawn.");
    }
  });
});

$("resetBtn").addEventListener("click", () => {
  if (!confirmTap($("resetBtn"), "Tap again to redraw")) return;
  socket.emit("reset", {}, (r) => { if (r?.error) toast(r.error, { error: true }); });
});

$("members").addEventListener("click", (e) => {
  const btn = e.target.closest(".kick-btn");
  if (!btn?.dataset.id) return;
  if (!btn.dataset.armed) {
    btn.dataset.armed = "1";
    btn.classList.add("confirm");
    btn.textContent = "Remove";
    setTimeout(() => {
      if (!btn.isConnected) return;
      delete btn.dataset.armed;
      btn.classList.remove("confirm");
      btn.innerHTML = `<svg><use href="#i-x"/></svg>`;
    }, 3000);
    return;
  }
  socket.emit("kick", { memberId: btn.dataset.id }, (r) => {
    if (r?.error) toast(r.error, { error: true });
  });
});

$("copyLink").addEventListener("click", async () => {
  const url = `${location.origin}/#${me.roomId}`;
  const label = $("copyLinkText");
  try {
    if (canShare) {
      await navigator.share({ title: "Gift Draw", url });
      return;
    }
    await navigator.clipboard.writeText(url);
    label.textContent = "Copied!";
  } catch (err) {
    if (err?.name === "AbortError") return;
    label.textContent = me.roomId;
  }
  setTimeout(() => (label.textContent = inviteLabel), 1600);
});

applyHashMode();
