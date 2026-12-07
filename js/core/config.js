(function () {
    "use strict";
    window.Likestop = window.Likestop || {};
    const HOST = "https://api.likestop.workers.dev/v1";
    Likestop.API_BASE = {
        wmata: HOST + "/wmata",
        mbta: HOST + "/mbta",
        tfl: HOST + "/tfl",
        sl: HOST + "/sl",
        arlanda: HOST + "/arlanda",
        mta: HOST + "/mta",
        track: HOST + "/track",
    };
    Likestop.apiBase = id => Likestop.API_BASE[id];

    function cookie(name) {
        try {
            const hit = String(document.cookie || "").split("; ")
                .find(part => part.startsWith(name + "="));
            return hit ? decodeURIComponent(hit.slice(name.length + 1)) : "";
        } catch (e) { return ""; }
    }

    function newId() {
        try {
            if (crypto && typeof crypto.randomUUID === "function")
                return crypto.randomUUID();
        } catch (e) { /* fall through */ }
        return "anon-" + Date.now().toString(36) + "-" +
            Math.random().toString(36).slice(2, 12);
    }

    let anonId = cookie("likestop_id");
    if (!anonId) {
        anonId = newId();
        try {
            const secure = location && location.protocol === "https:" ? "; Secure" : "";
            document.cookie = `likestop_id=${encodeURIComponent(anonId)}`
                + `; max-age=31536000; path=/; SameSite=Lax${secure}`;
        } catch (e) { /* session-only */ }
    }
    Likestop.anonId = anonId;
})();
