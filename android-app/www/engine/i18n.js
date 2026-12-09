(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.XMapsI18n = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const DICTIONARIES = {
        en: {
            search_placeholder: 'Search here',
            tab_explore: 'Explore',
            tab_saved: 'Saved',
            tab_offline: 'Offline',
            tab_trips: 'Trips',
            tab_settings: 'Settings',
            settings_title: 'Settings & About',
            nav_prefs_title: 'Navigation Preferences',
            app_language: 'App & Voice Language',
            tts_voice: 'Guidance Voice',
            tts_preview: 'Preview Voice',
            start_navigation: 'Start',
            exit_navigation: 'Exit',
            rerouting: 'Rerouting...',
            gps_standby: 'GPS Standby',
            online_label: 'Online',
            offline_label: 'Offline',
            saved_title: 'Saved Places',
            trips_title: 'Trip History & Analytics',
            voice_title: 'Voice & Hands-Free',
            confirm_end_nav: 'End active navigation? Say yes or tap End Navigation.',
            mic_unavailable: 'Voice recognition unavailable on device. Use typed input.',
            arrived_dest: 'You have arrived at {dest}',
            arrived_stop: 'Arrived at {stop}. Continuing to {next}',
            skipped_stop: 'Skipped {stop}. Heading to {next}',
            voice_preview_phrase: 'X MAPS voice guidance ready in English',
            voice_on: 'Voice guidance on',
            follow_route: 'Follow route'
        },
        hi: {
            search_placeholder: 'यहाँ खोजें',
            tab_explore: 'खोजें',
            tab_saved: 'सेव',
            tab_offline: 'ऑफ़लाइन',
            tab_trips: 'यात्राएं',
            tab_settings: 'सेटिंग्स',
            settings_title: 'सेटिंग्स और जानकारी',
            nav_prefs_title: 'नेविगेशन प्राथमिकताएं',
            app_language: 'ऐप और वॉयस भाषा',
            tts_voice: 'वॉयस गाइडेंस आवाज़',
            tts_preview: 'आवाज़ सुनें',
            start_navigation: 'शुरू करें',
            exit_navigation: 'बाहर जाएं',
            rerouting: 'नया मार्ग खोजा जा रहा है...',
            gps_standby: 'जीपीएस स्टैंडबाय',
            online_label: 'ऑनलाइन',
            offline_label: 'ऑफ़लाइन',
            saved_title: 'सेव किए गए स्थान',
            trips_title: 'यात्रा इतिहास और विश्लेषण',
            voice_title: 'वॉयस खोज और कमांड',
            confirm_end_nav: 'सक्रिय नेविगेशन समाप्त करें? हाँ बोलें या समाप्त दबाएं।',
            mic_unavailable: 'वॉयस पहचान उपलब्ध नहीं है। टाइप करके कमांड दें।',
            arrived_dest: 'आप {dest} पर पहुंच गए हैं',
            arrived_stop: 'आप {stop} पर पहुंच गए हैं। अब {next} की ओर बढ़ें',
            skipped_stop: '{stop} छोड़ा गया। अब {next} की ओर जाएं',
            voice_preview_phrase: 'X MAPS हिंदी वॉयस नेविगेशन तैयार है',
            voice_on: 'वॉयस गाइडेंस चालू है',
            follow_route: 'मार्ग का पालन करें'
        }
    };

    function normalizePreference(pref) {
        const s = String(pref || '').trim().toLowerCase();
        if (s === 'hi' || s === 'hi-in' || s === 'hindi') return 'hi';
        if (s === 'en' || s === 'en-in' || s === 'en-us' || s === 'english') return 'en';
        return 'auto';
    }

    function resolveUiLanguage(pref = 'auto', systemLocale = '') {
        const normalized = normalizePreference(pref);
        if (normalized !== 'auto') return normalized;
        const sys = String(systemLocale || (typeof navigator !== 'undefined' ? navigator.language : '') || '').toLowerCase();
        return sys.startsWith('hi') ? 'hi' : 'en';
    }

    function t(key, params = {}, lang = 'en') {
        const l = DICTIONARIES[lang] ? lang : 'en';
        let str = DICTIONARIES[l][key] || DICTIONARIES.en[key] || key;
        if (params && typeof params === 'object') {
            Object.keys(params).forEach(k => {
                str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(params[k] ?? ''));
            });
        }
        return str;
    }

    function applyTranslations(doc, lang = 'en') {
        if (!doc || typeof doc.querySelectorAll !== 'function') return;
        const l = DICTIONARIES[lang] ? lang : 'en';
        if (doc.documentElement && typeof doc.documentElement.setAttribute === 'function') {
            doc.documentElement.setAttribute('lang', l);
        }
        doc.querySelectorAll('[data-i18n]').forEach(el => {
            const k = el.dataset ? el.dataset.i18n : (el.getAttribute && el.getAttribute('data-i18n'));
            if (k) el.textContent = t(k, {}, l);
        });
        doc.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const k = el.dataset ? el.dataset.i18nPlaceholder : (el.getAttribute && el.getAttribute('data-i18n-placeholder'));
            if (k && 'placeholder' in el) el.placeholder = t(k, {}, l);
        });
    }

    function formatDistanceSpeech(meters, units = 'metric', lang = 'en') {
        if (!Number.isFinite(meters) || meters < 0) return '';
        const isHi = lang === 'hi';
        if (units === 'imperial') {
            const ft = meters * 3.28084;
            if (ft < 1000) return `${Math.max(10, Math.round(ft / 10) * 10)} ${isHi ? 'फीट' : 'feet'}`;
            const mi = (meters / 1609.344).toFixed(1);
            return `${mi} ${isHi ? 'मील' : 'miles'}`;
        }
        if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} ${isHi ? 'मीटर' : 'meters'}`;
        return `${(meters / 1000).toFixed(1)} ${isHi ? 'किलोमीटर' : 'kilometers'}`;
    }

    function translateManeuver(step, lang = 'en') {
        if (!step) return t('follow_route', {}, lang);
        const type = String(step.type || '').toLowerCase();
        const mod = String(step.modifier || '').toLowerCase();
        const road = step.roadName || step.name || '';
        const exitNum = Number.isInteger(step.exit) && step.exit > 0 ? step.exit : null;

        if (lang !== 'hi') {
            if (type === 'roundabout' || type === 'rotary' || type === 'exit_roundabout') {
                const ex = exitNum ? `Take exit ${exitNum}` : 'Enter roundabout';
                return road ? `${ex} onto ${road}` : ex;
            }
            if (step.instruction) return step.instruction;
            if (type === 'arrive') return 'Arrive at destination';
            const dir = mod ? `${mod} ` : '';
            return road ? `Turn ${dir}onto ${road}` : 'Continue straight';
        }

        const roadClause = road ? `${road} पर ` : '';
        if (type === 'arrive') return 'आप गंतव्य पर पहुंचने वाले हैं';
        if (type === 'depart') return road ? `${road} से शुरू करें` : 'यात्रा शुरू करें';
        if (type === 'roundabout' || type === 'rotary' || type === 'exit_roundabout') {
            if (exitNum) return `${roadClause}गोलचक्कर से एग्ज़िट ${exitNum} लें`;
            return `${roadClause}गोलचक्कर में प्रवेश करें`;
        }
        if (type === 'merge') return `${roadClause}आगे मुख्य मार्ग में मिलें`;
        if (type === 'fork') {
            return mod.includes('left') ? `${roadClause}बाईं ओर रहें` : `${roadClause}दाईं ओर रहें`;
        }
        if (type === 'exit' || type === 'off ramp' || type === 'exit_ramp') {
            return `${roadClause}एग्ज़िट लें`;
        }
        if (mod.includes('uturn') || mod.includes('u-turn')) return `${roadClause}यू-टर्न लें`;
        if (mod.includes('sharp left') || mod === 'left') return `${roadClause}बाएं मुड़ें`;
        if (mod.includes('slight left')) return `${roadClause}हल्का बाएं मुड़ें`;
        if (mod.includes('sharp right') || mod === 'right') return `${roadClause}दाएं मुड़ें`;
        if (mod.includes('slight right')) return `${roadClause}हल्का दाएं मुड़ें`;
        return road ? `${road} पर सीधे चलें` : 'सीधे आगे बढ़ें';
    }

    function formatNavigationSpeech({ step = null, distMeters = null, units = 'metric', lang = 'en', mode = 'upcoming' } = {}) {
        const l = DICTIONARIES[lang] ? lang : 'en';
        const action = translateManeuver(step, l);
        if (mode === 'arrive') return action;
        if (distMeters !== null && Number.isFinite(distMeters) && distMeters > 15) {
            const distStr = formatDistanceSpeech(distMeters, units, l);
            return l === 'hi' ? `${distStr} में ${action}` : `In ${distStr}, ${action}`;
        }
        return action;
    }

    function toBcp47(lang = 'en') {
        return resolveUiLanguage(lang) === 'hi' ? 'hi-IN' : 'en-IN';
    }

    return {
        DICTIONARIES,
        normalizePreference,
        resolveUiLanguage,
        t,
        applyTranslations,
        formatDistanceSpeech,
        translateManeuver,
        formatNavigationSpeech,
        toBcp47
    };
});
