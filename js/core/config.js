(function () {
    "use strict";
    window.Likestop = window.Likestop || {};
    const HOST = "https://api.likestop.workers.dev/v1";
    Likestop.API_BASE = {
        wmata: HOST + "/wmata",
        mbta: HOST + "/mbta",
        tfl: HOST + "/tfl",
        mta: HOST + "/mta",
    };
    Likestop.apiBase = id => Likestop.API_BASE[id];
})();
