// Firmware the page installs from a file the user picks: the official Frame1 images (so going back
// to stock doesn't need the Windows Frame1 updater, which writes without erasing), and the HayBox
// builds this page bundles. Anything else is refused unless the page is opened with
// ?anyfirmware=1, for development. Matched by the SHA-256 of the app image as imagesFromFile()
// decodes it; a .hex and a .bin of the same version differ (the .hex leaves a 4-byte gap erased
// where the .bin has zeros), so both are listed.

export const OFFICIAL_FRAME1 = {
    "5bb51b66efcbd7dc11c7a6831d25c7e2980a67cec98019397f7133f62c971e7f": "2.3.1", // Frame1 2.3.1 Final.hex
    "a2002775ee4e9e746bf7e9a8dfa894518b2a66c2bd75f2e61f06933d32f3e593": "2.3.1", // Frame1 2.3.1 Final.bin (updater.frame1.gg)
    "180d2846fb178850dd4001cc3bc3f0fc2e039c2d3d88088b1b96a4a001ba07d6": "2.1b3", // Frame1 v2.1b3.hex (frame1.gg/pages/downloads)
    "39b669f8d1782790e810d5ce58e9a9d4492e4f4e55e4dddb4d1a74ae10ee9813": "2.1b3", // the same as .bin
};

export const ANY_FIRMWARE = typeof location !== "undefined" && new URLSearchParams(location.search).get("anyfirmware") === "1";

export async function sha256Hex(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// { kind: "stock" | "haybox" | "tester", name } for a known app image, else null. `bundled` is
// the manifest entry for this controller (its app and tester are HayBox's own builds).
export async function identifyApp(app, bundled) {
    const hash = await sha256Hex(app);
    if (OFFICIAL_FRAME1[hash]) return { kind: "stock", name: `the original Frame1 firmware (${OFFICIAL_FRAME1[hash]})` };
    if (bundled?.app?.sha256 === hash) return { kind: "haybox", name: "HayBox" };
    if (bundled?.tester?.sha256 === hash) return { kind: "tester", name: "the button tester" };
    return null;
}
