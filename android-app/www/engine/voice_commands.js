(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.XMapsVoiceCommands = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const VOICE_PREF_KEY = 'xmaps_voice_cmd_prefs_v1';
    const SUPPORTED_LANGUAGES = ['en-IN', 'hi-IN'];

    function normalizeLanguage(lang) {
        const s = String(lang || '').trim().toLowerCase();
        if (s === 'hi' || s === 'hi-in' || s === 'hindi') return 'hi-IN';
        if (s === 'en' || s === 'en-in' || s === 'en-us' || s === 'en-gb' || s === 'english') return 'en-IN';
        return 'en-IN';
    }

    function normalizeVoicePrefs(raw) {
        const obj = raw && typeof raw === 'object' ? raw : {};
        return {
            language: normalizeLanguage(obj.language)
        };
    }

    function cleanUtterance(raw) {
        return String(raw || '')
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/[।?!.,]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function stripOuterQuotes(s) {
        return String(s || '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
    }

    function parseRouteNumber(low) {
        if (/\b(1|one|first|ek|pahla|pehla)\b/.test(low) || /पहला|रूट\s*1/.test(low)) return 0;
        if (/\b(2|two|second|do|dusra|doosra|alternative|alt)\b/.test(low) || /दूसरा|रूट\s*2/.test(low)) return 1;
        if (/\b(3|three|third|teen|teesra|tisra)\b/.test(low) || /तीसरा|रूट\s*3/.test(low)) return 2;
        return null;
    }

    function extractStopQuery(text) {
        let q = text;
        const patterns = [
            /^(?:please\s+)?(?:add\s+(?:a\s+)?(?:intermediate\s+)?stop(?:\s+at|\s+near|\s+to)?|add\s+waypoint(?:\s+at)?|stop\s+at|via)\s+(.+)$/i,
            /^(.+?)\s+(?:को\s+)?(?:स्टॉप|रास्ते\s+में|बीच\s+में)\s*(?:जोड़ो|डालो|ऐड\s+करो)$/i,
            /^(?:स्टॉप\s+जोड़ो|बीच\s+में\s+जोड़ो|stop\s+jodo)\s+(.+)$/i,
            /^(.+?)\s+stop\s+(?:jodo|daalo|add\s+karo)$/i
        ];
        for (let i = 0; i < patterns.length; i++) {
            const m = q.match(patterns[i]);
            if (m && m[1]) {
                q = stripOuterQuotes(cleanUtterance(m[1]));
                if (q) return q;
            }
        }
        return '';
    }

    function extractSearchQuery(text) {
        let q = text;
        let autoNavigate = false;
        const navPrefixes = [
            /^(?:please\s+)?(?:navigate|directions|drive|walk|route|take\s+me|go)\s+(?:to\s+)?(.+)$/i,
            /^(?:please\s+)?(?:search|find|look\s+up|show(?:\s+me)?)\s+(?:for\s+)?(.+)$/i,
            /^(.+?)\s+(?:ले\s*चलो|जाना\s+है|जाओ|चलो|खोजो|ढूंढो|का\s+रास्ता|दिखाओ)$/i,
            /^(.+?)\s+(?:le\s+chalo|jana\s+hai|jaana\s+hai|jao|khojo|dhundho|ka\s+rasta|dikhao)$/i
        ];
        for (let i = 0; i < navPrefixes.length; i++) {
            const m = q.match(navPrefixes[i]);
            if (m && m[1]) {
                q = stripOuterQuotes(cleanUtterance(m[1]));
                autoNavigate = i === 0 || i === 2 || i === 3;
                break;
            }
        }
        q = q.replace(/^(?:को|तक|पर|for|to)\s+/i, '').replace(/\s+(?:पर|तक|को)$/i, '').trim();
        return { query: q, autoNavigate };
    }

    function parseVoiceCommand(rawText, { lang = 'en-IN', hasPendingEndConfirm = false } = {}) {
        const language = normalizeLanguage(lang);
        const text = cleanUtterance(rawText);
        if (!text) {
            return { action: 'empty', query: '', lang: language, sourceText: '' };
        }
        const low = text.toLowerCase();

        if (hasPendingEndConfirm) {
            if (/^(?:yes|yeah|yep|confirm|sure|ok|end|stop|haan|han|ha|theek\s+hai)$/i.test(low) ||
                /^(?:हाँ|हां|जी|ठीक|समाप्त|बंद\s*करो)$/.test(text)) {
                return { action: 'confirm_end', lang: language, sourceText: text };
            }
            if (/^(?:no|nope|cancel|keep|continue|nahi|nahin|mat|ruk)$/i.test(low) ||
                /^(?:नहीं|ना|रद्द|मत\s*करो|जारी\s*रखो)$/.test(text)) {
                return { action: 'cancel_end', lang: language, sourceText: text };
            }
        }

        if (/^(?:unmute|enable\s+voice|turn\s+on\s+voice|voice\s+on|sound\s+on)$/i.test(low) ||
            /^(?:aawaz|awaz|awaaz|voice|sound)\s*(?:chalu|on|karo\s+on)$/i.test(low) ||
            /(?:आवाज|आवाज़)\s*(?:चालू|ऑन|शुरू)|अनम्यूट/.test(text)) {
            return { action: 'unmute', lang: language, sourceText: text };
        }

        if (/^(?:mute|silence|quiet|mute\s+voice|turn\s+off\s+voice|voice\s+off|sound\s+off)$/i.test(low) ||
            /^(?:aawaz|awaz|awaaz|voice|sound)\s*(?:band|off)(?:\s*karo)?$/i.test(low) ||
            /(?:आवाज|आवाज़)\s*(?:बंद|म्यूट)|म्यूट\s*करो|चुप/.test(text)) {
            return { action: 'mute', lang: language, sourceText: text };
        }

        if (/^(?:(?:recenter|re-center|center|centre)(?:\s+map)?|my\s+location|where\s+am\s+i|follow\s+me)$/i.test(low) ||
            /^(?:meri\s+location(?:\s+dikhao)?|location\s+dikhao|center\s+karo)$/i.test(low) ||
            /रीसेंटर|मेरी\s*लोकेशन|लोकेशन\s*दिखाओ|कहां\s*हूं/.test(text)) {
            return { action: 'recenter', lang: language, sourceText: text };
        }

        if (/^(?:end|stop|cancel|exit|quit)\s+(?:this\s+)?(?:navigation|route|trip|guidance)$/i.test(low) ||
            /^(?:end\s+nav|stop\s+nav|exit\s+nav)$/i.test(low) ||
            /^(?:navigation|yatra|route)\s+(?:band|samapt|khatam)(?:\s*karo)?$/i.test(low) ||
            /(?:नेविगेशन|यात्रा|रूट)\s*(?:बंद|समाप्त|रद्द)|यात्रा\s*खत्म/.test(text)) {
            return { action: 'end_nav', requiresConfirmation: true, lang: language, sourceText: text };
        }

        if (/^(?:start|begin|launch)\s+(?:navigation|route|trip|guidance)$/i.test(low) ||
            /^(?:navigation\s+shuru(?:\s+karo)?|shuru\s+karo|yatra\s+shuru)$/i.test(low) ||
            /(?:नेविगेशन|यात्रा)\s*शुरू|शुरू\s*करो/.test(text)) {
            return { action: 'start_nav', lang: language, sourceText: text };
        }

        if (/\b(?:route|रूट)\b/i.test(text) && !/\broute\s+to\b/i.test(low)) {
            const idx = parseRouteNumber(low);
            if (idx !== null) {
                return { action: 'select_route', routeIndex: idx, lang: language, sourceText: text };
            }
        }
        if (/^(?:select|choose|pick|use)\s+(?:first|second|third|alternative|alt)\s*(?:route)?$/i.test(low) ||
            /^(?:पहला|दूसरा|तीसरा)\s*रूट(?:\s*चुनो)?$/.test(text)) {
            const idx = parseRouteNumber(low);
            if (idx !== null) {
                return { action: 'select_route', routeIndex: idx, lang: language, sourceText: text };
            }
        }

        if (/^(?:(?:please\s+)?(?:navigate|directions|drive|walk|go|take\s+me)\s+(?:to\s+)?)?(?:my\s+)?home$/i.test(low) ||
            /^(?:mere\s+)?(?:ghar)(?:\s+(?:jao|chalo|le\s+chalo|jana\s+hai|jaana\s+hai))?$/i.test(low) ||
            /^(?:मेरे\s+)?(?:घर)(?:\s+(?:जाओ|चलो|ले\s*चलो|जाना\s+है))?$/.test(text)) {
            return { action: 'home', lang: language, sourceText: text };
        }

        if (/^(?:(?:please\s+)?(?:navigate|directions|drive|walk|go|take\s+me)\s+(?:to\s+)?)?(?:my\s+)?(?:work|office)$/i.test(low) ||
            /^(?:mere\s+)?(?:kaam|daftar|office)(?:\s+(?:par|ko))?(?:\s+(?:jao|chalo|le\s+chalo|jana\s+hai|jaana\s+hai))?$/i.test(low) ||
            /^(?:मेरे\s+)?(?:काम|दफ्तर|ऑफिस)(?:\s+(?:पर|को))?(?:\s+(?:जाओ|चलो|ले\s*चलो|जाना\s+है))?$/.test(text)) {
            return { action: 'work', lang: language, sourceText: text };
        }

        if (/^(?:add\s+(?:a\s+)?stop|add\s+waypoint|स्टॉप\s+जोड़ो|stop\s+jodo)$/i.test(low)) {
            return { action: 'clarify', reason: 'missing_stop_query', lang: language, sourceText: text };
        }
        const stopQuery = extractStopQuery(text);
        if (stopQuery) {
            return { action: 'add_stop', query: stopQuery, lang: language, sourceText: text };
        }

        const parsedSearch = extractSearchQuery(text);
        if (!parsedSearch.query) {
            return { action: 'clarify', reason: 'missing_destination', lang: language, sourceText: text };
        }
        return {
            action: 'search',
            query: parsedSearch.query,
            autoNavigate: parsedSearch.autoNavigate,
            lang: language,
            sourceText: text
        };
    }

    function describeSpeechCapability(cap) {
        const c = cap && typeof cap === 'object' ? cap : {};
        const nativeAvail = Boolean(c.nativeSupported || c.available);
        const webAvail = Boolean(c.webSupported);
        const offlineCapable = Boolean(c.offlineSupported || c.onDeviceSupported);
        if (!nativeAvail && !webAvail) {
            return {
                available: false,
                offlineCapable: false,
                networkRequired: false,
                disclosure: 'Voice recognition is unavailable on this device/runtime. Use typed command input (works 100% offline).'
            };
        }
        if (nativeAvail && offlineCapable) {
            return {
                available: true,
                offlineCapable: true,
                networkRequired: false,
                disclosure: 'On-device offline speech recognition is preferred when language packs are installed; OS speech engine may use network if unavailable.'
            };
        }
        return {
            available: true,
            offlineCapable: false,
            networkRequired: true,
            disclosure: 'Speech recognition uses the device or browser service and may require an internet connection when offline language packs are absent. Typed commands always work offline.'
        };
    }

    function createSpeechController({ nativePlugin = null, webRecognitionCtor = null, onState = null, onPartial = null, onResult = null, onError = null } = {}) {
        let listening = false;
        let webRec = null;
        let listenersBound = false;

        function bindNative() {
            if (!nativePlugin || listenersBound || typeof nativePlugin.addListener !== 'function') return;
            listenersBound = true;
            nativePlugin.addListener('speechState', (ev) => {
                listening = Boolean(ev && ev.listening);
                if (onState) onState({ listening });
            });
            nativePlugin.addListener('speechPartial', (ev) => {
                if (ev && ev.text && onPartial) onPartial(ev.text);
            });
            nativePlugin.addListener('speechResult', (ev) => {
                listening = false;
                if (onState) onState({ listening: false });
                if (onResult) onResult(String(ev?.text || ''));
            });
            nativePlugin.addListener('speechError', (ev) => {
                listening = false;
                if (onState) onState({ listening: false });
                if (onError) onError(String(ev?.message || 'Speech recognition failed'), ev?.code);
            });
        }

        async function getCapabilities() {
            if (nativePlugin && typeof nativePlugin.getCapabilities === 'function') {
                const cap = await nativePlugin.getCapabilities().catch(() => null);
                if (cap) {
                    return describeSpeechCapability({
                        nativeSupported: Boolean(cap.available),
                        offlineSupported: Boolean(cap.onDeviceSupported),
                        webSupported: Boolean(webRecognitionCtor)
                    });
                }
            }
            return describeSpeechCapability({
                nativeSupported: false,
                offlineSupported: false,
                webSupported: Boolean(webRecognitionCtor)
            });
        }

        async function start(lang = 'en-IN') {
            const safeLang = normalizeLanguage(lang);
            if (listening) return { started: true };
            if (nativePlugin && typeof nativePlugin.startListening === 'function') {
                bindNative();
                if (typeof nativePlugin.checkMicPermission === 'function') {
                    const chk = await nativePlugin.checkMicPermission().catch(() => ({ granted: false }));
                    if (!chk?.granted) {
                        const req = typeof nativePlugin.requestMicPermission === 'function'
                            ? await nativePlugin.requestMicPermission().catch(() => ({ granted: false }))
                            : { granted: false };
                        if (!req?.granted) {
                            if (onError) onError('Microphone permission denied');
                            return { started: false, reason: 'permission_denied' };
                        }
                    }
                }
                try {
                    listening = true;
                    if (onState) onState({ listening: true });
                    await nativePlugin.startListening({ lang: safeLang, preferOffline: true });
                    return { started: true, backend: 'native' };
                } catch (err) {
                    listening = false;
                    if (onState) onState({ listening: false });
                    if (onError) onError(err?.message || 'Speech unavailable');
                    return { started: false, reason: err?.message || 'start_failed' };
                }
            }

            if (typeof webRecognitionCtor === 'function') {
                try {
                    const rec = new webRecognitionCtor();
                    rec.lang = safeLang;
                    rec.continuous = false;
                    rec.interimResults = true;
                    rec.maxAlternatives = 1;
                    rec.onresult = (e) => {
                        const res = e?.results?.[0];
                        if (!res) return;
                        const transcript = res[0]?.transcript || '';
                        if (res.isFinal) {
                            listening = false;
                            if (onState) onState({ listening: false });
                            if (onResult) onResult(transcript);
                        } else if (transcript && onPartial) {
                            onPartial(transcript);
                        }
                    };
                    rec.onerror = (e) => {
                        listening = false;
                        if (onState) onState({ listening: false });
                        if (onError) onError(e?.error || 'Speech recognition failed');
                    };
                    rec.onend = () => {
                        if (listening) {
                            listening = false;
                            if (onState) onState({ listening: false });
                        }
                    };
                    webRec = rec;
                    listening = true;
                    if (onState) onState({ listening: true });
                    rec.start();
                    return { started: true, backend: 'web' };
                } catch (err) {
                    listening = false;
                    if (onState) onState({ listening: false });
                    if (onError) onError(err?.message || 'Speech unavailable');
                    return { started: false, reason: 'web_start_failed' };
                }
            }

            if (onError) onError('Voice recognition unavailable on this device. Use typed commands.');
            return { started: false, reason: 'unavailable' };
        }

        async function stop() {
            listening = false;
            if (onState) onState({ listening: false });
            if (nativePlugin && typeof nativePlugin.stopListening === 'function') {
                await nativePlugin.stopListening().catch(() => {});
            }
            if (webRec && typeof webRec.stop === 'function') {
                try { webRec.stop(); } catch {}
                webRec = null;
            }
        }

        return {
            start,
            stop,
            getCapabilities,
            isListening: () => listening
        };
    }

    return {
        VOICE_PREF_KEY,
        SUPPORTED_LANGUAGES,
        normalizeLanguage,
        normalizeVoicePrefs,
        parseVoiceCommand,
        describeSpeechCapability,
        createSpeechController
    };
});
