// Live view for the Frame1 button tester (config/frame1/tester): talks to it over Web Serial and
// lights up each button as it's pressed. Its protocol is text lines; see tester.cpp.

import { el } from "./editor.js";

// The tester's names, grouped the way they sit on the controller.
const GROUPS = [
    ["Left hand", ["L", "Left", "Down", "Right"]],
    ["Left thumb", ["ModX", "ModY"]],
    ["Middle", ["Start"]],
    ["Right hand", ["R", "Y", "LS", "MS", "B", "X", "Z", "Up"]],
    ["Right thumb", ["A", "CUp", "CLeft", "CDown", "CRight"]],
];
const LABELS = { ModX: "Mod X", ModY: "Mod Y", LS: "Lightshield", MS: "Midshield", CUp: "C-Up", CLeft: "C-Left", CDown: "C-Down", CRight: "C-Right" };
const ALL = GROUPS.flatMap(([, names]) => names);

export class TesterView {
    // onDone(): called after the tester restarts into update mode.
    constructor({ log, render, onDone }) {
        this.log = log;
        this.requestRender = render;
        this.onDone = onDone;
        this.reset();
    }

    reset() {
        this.port = null;
        this.state = "idle"; // idle | connecting | live | error
        this.error = null;
        this.polarity = null;
        this.held = new Set(); // pressed right now
        this.seen = new Set(); // pressed at least once
        this.heldAtStart = [];
        this.allLogged = false;
        this.other = []; // other pin activity, newest last
    }

    async connect() {
        let port;
        try {
            // Opened straight after the click (see chooseController in updater.js).
            port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x1209, usbProductId: 0x0001 }] });
        } catch (e) {
            if (e.name === "NotFoundError") return; // cancelled
            this.fail(e.message);
            return;
        }
        this.reset();
        this.port = port;
        this.state = "connecting";
        this.requestRender();
        try {
            await port.open({ baudRate: 115200 });
            port.addEventListener?.("disconnect", () => {
                if (this.state === "live") this.fail("The controller was unplugged.");
            });
            this.readLoop();
            await this.send("hello");
            setTimeout(() => {
                if (this.state === "connecting") {
                    this.fail("That isn't the button tester (no answer). Pick \"Frame1 Button Tester\", or install the tester first.");
                }
            }, 2000);
        } catch (e) {
            this.fail(e.message);
        }
    }

    fail(message) {
        this.state = "error";
        this.error = message;
        this.log(`Button tester: ${message}`, "error");
        this.close();
        this.requestRender();
    }

    async send(text) {
        const w = this.port.writable.getWriter();
        try {
            await w.write(new TextEncoder().encode(text + "\n"));
        } finally {
            w.releaseLock();
        }
    }

    async readLoop() {
        const decoder = new TextDecoder();
        let buf = "";
        try {
            this.reader = this.port.readable.getReader();
            while (true) {
                const { value, done } = await this.reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                let nl;
                while ((nl = buf.indexOf("\n")) >= 0) {
                    this.line(buf.slice(0, nl).trim());
                    buf = buf.slice(nl + 1);
                }
            }
        } catch {
            // Port closed or the device went away.
        } finally {
            try { this.reader?.releaseLock(); } catch { /* already released */ }
        }
    }

    line(text) {
        const [kind, a, b, c] = text.split(" ");
        if (kind === "TESTER") {
            this.polarity = b; // "low" or "high"
            this.log(`Button tester connected (switches active ${b === "high" ? "high: Heavy" : "low: Light"})`);
        } else if (kind === "HELD") {
            this.heldAtStart.push(a);
            this.held.add(a);
        } else if (kind === "LOW") {
            if (!["PD3", "PF4", "PB12", "PB13"].includes(a)) this.other.push(`${a}${b ? ` (${b})` : ""} low at start`);
        } else if (kind === "READY") {
            this.state = "live";
        } else if (kind === "PRESS") {
            this.held.add(a);
            this.seen.add(a);
            if (this.seen.size === ALL.length && !this.allLogged) {
                this.allLogged = true;
                this.log(`Button tester: all ${ALL.length} buttons reached the chip`, "success");
            }
        } else if (kind === "RELEASE") {
            this.held.delete(a);
        } else if (kind === "PIN") {
            this.other.push(`${a}${b !== "-" ? ` (${b})` : ""} went ${c.toLowerCase()}`);
        } else if (kind === "NOISY") {
            this.other.push(`${a} flickers too fast; ignored`);
        } else {
            return;
        }
        if (this.other.length > 30) this.other.splice(0, this.other.length - 30);
        this.requestRender();
    }

    async close() {
        try { await this.reader?.cancel(); } catch { /* gone */ }
        try { await this.port?.close(); } catch { /* gone */ }
    }

    // One line for the Log (what people send when they ask for help).
    summary() {
        const name = (n) => LABELS[n] ?? n;
        const missing = ALL.filter((n) => !this.seen.has(n));
        const parts = [missing.length ? `not pressed: ${missing.map(name).join(", ")}` : `all ${ALL.length} buttons reached the chip`];
        if (this.heldAtStart.length) parts.push(`held at start: ${this.heldAtStart.map(name).join(", ")}`);
        if (this.other.length) parts.push(`other pins: ${this.other.join("; ")}`);
        return `Button tester (switches active ${this.polarity}): ${parts.join(" | ")}`;
    }

    async finish() {
        if (this.state === "live") this.log(this.summary(), this.seen.size === ALL.length ? "success" : "warn");
        try {
            await this.send("dfu");
        } catch {
            // It may already be restarting.
        }
        await this.close();
        this.log("Button tester: restarting into update mode");
        this.reset();
        this.onDone();
    }

    render(updateButton) {
        const hasSerial = "serial" in navigator;
        if (this.state !== "live") {
            return el("div", {},
                el("p", {}, "Plug the controller into a USB port on your computer, holding nothing, then connect to the tester and pick ",
                    el("b", {}, "Frame1 Button Tester"), " from the list."),
                el("button", { class: "primary", disabled: !hasSerial || this.state === "connecting", onclick: () => this.connect() },
                    this.state === "connecting" ? "Connecting…" : "Connect to the button tester"),
                hasSerial ? null : el("p", { class: "notice error" }, "This browser can't open serial ports. Use desktop Chrome or Edge."),
                this.state === "error" ? el("p", { class: "notice error" }, this.error) : null);
        }
        const missing = ALL.filter((n) => !this.seen.has(n));
        return el("div", {},
            el("p", {}, "Press and release every button. Each one turns green once the controller's chip has seen it.",
                this.polarity === "high" ? " (Optical switches detected: a Frame1 Heavy.)" : ""),
            this.heldAtStart.length ? el("p", { class: "notice warn" }, "Read as held when it started: ",
                this.heldAtStart.map((n) => LABELS[n] ?? n).join(", "), ". If you weren't holding these, they may be stuck or shorted.") : null,
            el("div", { class: "tester-groups" }, ...GROUPS.map(([title, names]) => el("div", { class: "tester-group" },
                el("h4", {}, title),
                el("div", { class: "tester-buttons" }, ...names.map((n) => el("span", {
                    class: "tester-button" + (this.held.has(n) ? " held" : this.seen.has(n) ? " seen" : ""),
                }, LABELS[n] ?? n)))))),
            el("p", { class: missing.length ? "hint" : "notice success" }, missing.length
                ? `Not pressed yet: ${missing.map((n) => LABELS[n] ?? n).join(", ")}. A button that never turns green isn't reaching the chip: check its switch is seated in its socket (they're hot-swap) and its pins aren't bent.`
                : "Every button reached the chip."),
            this.other.length ? el("details", { class: "help" }, el("summary", {}, `Other pin activity (${this.other.length})`),
                el("ul", {}, ...this.other.map((t) => el("li", {}, el("code", {}, t))))) : null,
            el("div", { class: "actions-row" },
                el("button", { class: "primary", onclick: () => this.finish() }, "Done: back to HayBox"),
                el("span", { class: "hint" }, "Restarts it into update mode so you can reinstall HayBox (or hold ", el("b", {}, updateButton), " while plugging in).")));
    }
}
