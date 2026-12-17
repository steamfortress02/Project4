/**
 * CSUN Campus Map Quiz — Application Logic
 * -----------------------------------------
 * Implements a locked-viewport Google Maps quiz over the California State
 * University, Northridge (CSUN) campus. Users double-click where they think
 * each prompted building is located, receive immediate visual & animated
 * feedback, and compete against a live timer and persistent high score.
 */

(function () {
    "use strict";

    /* ----------------------------------------------------------------------
       1. Configuration & Constants
       ---------------------------------------------------------------------- */

    const HIGH_SCORE_STORAGE_KEY = "csunMapQuizHighScore_v1";

    /**
     * Locked map viewport centered on CSUN so all 5 quiz buildings—from
     * Bayramian Hall (west) to Student Recreation Center (east) and Campus
     * Store Complex (south) to Jacaranda Hall (north)—fit comfortably.
     * All map text labels are hidden so building names are never given away.
     */
    const MAP_CONFIG = {
        center: { lat: 34.2395, lng: -118.5282 },
        zoom: 16,
        minZoom: 16,
        maxZoom: 16,
        draggable: false,
        scrollwheel: false,
        disableDoubleClickZoom: true,
        gestureHandling: "none",
        keyboardShortcuts: false,
        zoomControl: false,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        rotateControl: false,
        scaleControl: false,
        clickableIcons: false,
        styles: [
            {
                featureType: "all",
                elementType: "labels",
                stylers: [{ visibility: "off" }]
            },
            {
                featureType: "landscape.man_made",
                elementType: "geometry.fill",
                stylers: [{ color: "#ede9df" }]
            },
            {
                featureType: "landscape.man_made",
                elementType: "geometry.stroke",
                stylers: [{ color: "#c9c1b2" }, { weight: 1 }]
            },
            {
                featureType: "poi.park",
                elementType: "geometry.fill",
                stylers: [{ color: "#cfe8c9" }]
            },
            {
                featureType: "road",
                elementType: "geometry.fill",
                stylers: [{ color: "#ffffff" }]
            },
            {
                featureType: "road",
                elementType: "geometry.stroke",
                stylers: [{ color: "#d6d1c4" }]
            }
        ]
    };

    /**
     * Five CSUN campus buildings (4 chosen + 1 assigned: Student Recreation Center—G4).
     * Bounds match the real CSUN building footprints with a slight outer margin for
     * fair double-click hit testing.
     */
    const QUIZ_LOCATIONS = [
        {
            id: "campus-store",
            name: "Campus Store Complex (Bookstore)",
            grid: "E2",
            bounds: { south: 34.23698, north: 34.23779, west: -118.52874, east: -118.52759 }
        },
        {
            id: "bayramian-hall",
            name: "Bayramian Hall",
            grid: "C4",
            bounds: { south: 34.23990, north: 34.24072, west: -118.53147, east: -118.53012 }
        },
        {
            id: "jacaranda-hall",
            name: "Jacaranda Hall",
            grid: "E5",
            bounds: { south: 34.24099, north: 34.24210, west: -118.52948, east: -118.52782 }
        },
        {
            id: "university-library",
            name: "University Library",
            grid: "D4",
            bounds: { south: 34.23978, north: 34.24040, west: -118.53000, east: -118.52865 }
        },
        {
            id: "student-recreation-center",
            name: "Student Recreation Center (SRC)",
            grid: "G4",
            isAssigned: true,
            bounds: { south: 34.23928, north: 34.24066, west: -118.52522, east: -118.52460 }
        }
    ];

    /* ----------------------------------------------------------------------
       2. Application State & DOM References
       ---------------------------------------------------------------------- */

    const quizState = {
        map: null,
        currentIndex: 0,
        correctCount: 0,
        wrongCount: 0,
        results: [],
        overlays: [],
        isFinished: false,
        startTimeMs: 0,
        elapsedMs: 0,
        timerIntervalId: null,
        toastTimeoutId: null,
        animationFrameIds: []
    };

    const dom = {
        timerDisplay: document.getElementById("timer-display"),
        progressDisplay: document.getElementById("progress-display"),
        scoreDisplay: document.getElementById("score-display"),
        highScoreDisplay: document.getElementById("high-score-display"),
        resetHighScoreBtn: document.getElementById("reset-high-score-btn"),
        playAgainTopBtn: document.getElementById("play-again-top-btn"),
        playAgainSummaryBtn: document.getElementById("play-again-summary-btn"),
        apiKeyBanner: document.getElementById("api-key-banner"),
        dismissBannerBtn: document.getElementById("dismiss-banner-btn"),
        authErrorBanner: document.getElementById("auth-error-banner"),
        questionList: document.getElementById("question-list"),
        finalSummary: document.getElementById("final-summary"),
        newHighScoreBadge: document.getElementById("new-high-score-badge"),
        finalHeadline: document.getElementById("final-headline"),
        finalAccuracy: document.getElementById("final-accuracy"),
        finalTime: document.getElementById("final-time"),
        mapStage: document.getElementById("map-stage"),
        mapElement: document.getElementById("map"),
        mapToast: document.getElementById("map-toast"),
        confettiCanvas: document.getElementById("confetti-canvas")
    };

    /* ----------------------------------------------------------------------
       3. Utility Helpers (Time, Geometry, High Score Storage)
       ---------------------------------------------------------------------- */

    /**
     * Formats milliseconds as MM:SS.d (tenths of a second).
     * @param {number} ms
     * @returns {string}
     */
    function formatTime(ms) {
        const clamped = Math.max(0, ms);
        const totalTenths = Math.floor(clamped / 100);
        const tenths = totalTenths % 10;
        const totalSeconds = Math.floor(totalTenths / 10);
        const seconds = totalSeconds % 60;
        const minutes = Math.floor(totalSeconds / 60);
        const mm = String(minutes).padStart(2, "0");
        const ss = String(seconds).padStart(2, "0");
        return `${mm}:${ss}.${tenths}`;
    }

    /**
     * Computes approximate ground distance in meters between a LatLng point and
     * the center of a bounds object using the Haversine formula.
     * @param {google.maps.LatLng} point
     * @param {{south:number, north:number, west:number, east:number}} bounds
     * @returns {number}
     */
    function distanceToBoundsCenterMeters(point, bounds) {
        const targetLat = (bounds.south + bounds.north) / 2;
        const targetLng = (bounds.west + bounds.east) / 2;
        const toRad = (deg) => (deg * Math.PI) / 180;
        const earthRadiusM = 6371000;
        const dLat = toRad(targetLat - point.lat());
        const dLng = toRad(targetLng - point.lng());
        const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(point.lat())) *
                Math.cos(toRad(targetLat)) *
                Math.sin(dLng / 2) *
                Math.sin(dLng / 2);
        return Math.round(2 * earthRadiusM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
    }

    function loadHighScore() {
        try {
            const raw = localStorage.getItem(HIGH_SCORE_STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (
                typeof parsed === "object" &&
                parsed !== null &&
                typeof parsed.correct === "number" &&
                typeof parsed.total === "number" &&
                typeof parsed.elapsedMs === "number"
            ) {
                return parsed;
            }
            return null;
        } catch (err) {
            return null;
        }
    }

    function saveHighScore(record) {
        try {
            localStorage.setItem(HIGH_SCORE_STORAGE_KEY, JSON.stringify(record));
        } catch (err) {
            // Ignore storage quota or privacy-mode restrictions gracefully.
        }
    }

    function clearHighScore() {
        try {
            localStorage.removeItem(HIGH_SCORE_STORAGE_KEY);
        } catch (err) {
            // Ignore storage restrictions gracefully.
        }
        renderHighScoreDisplay();
    }

    /**
     * Returns true if the current run beats the stored high score.
     * Requires at least 1 correct answer; ties are broken by faster completion time.
     */
    function isNewHighScore(correct, elapsedMs, previousBest) {
        if (correct <= 0) return false;
        if (!previousBest) return true;
        if (correct > previousBest.correct) return true;
        return correct === previousBest.correct && elapsedMs < previousBest.elapsedMs;
    }

    function renderHighScoreDisplay() {
        const best = loadHighScore();
        if (!best) {
            dom.highScoreDisplay.textContent = "--";
            return;
        }
        dom.highScoreDisplay.textContent = `${best.correct}/${best.total} • ${formatTime(best.elapsedMs)}`;
    }

    /* ----------------------------------------------------------------------
       4. Timer & UI Rendering
       ---------------------------------------------------------------------- */

    function startTimer() {
        stopTimer();
        quizState.startTimeMs = performance.now();
        quizState.elapsedMs = 0;
        dom.timerDisplay.textContent = "00:00.0";

        quizState.timerIntervalId = window.setInterval(function () {
            quizState.elapsedMs = performance.now() - quizState.startTimeMs;
            dom.timerDisplay.textContent = formatTime(quizState.elapsedMs);
        }, 100);
    }

    function stopTimer() {
        if (quizState.timerIntervalId !== null) {
            window.clearInterval(quizState.timerIntervalId);
            quizState.timerIntervalId = null;
        }
        if (quizState.startTimeMs > 0 && !quizState.isFinished) {
            quizState.elapsedMs = performance.now() - quizState.startTimeMs;
            dom.timerDisplay.textContent = formatTime(quizState.elapsedMs);
        }
    }

    function updateHud() {
        const total = QUIZ_LOCATIONS.length;
        const displayedQuestion = Math.min(quizState.currentIndex + 1, total);
        dom.progressDisplay.textContent = quizState.isFinished
            ? `Complete (${total}/${total})`
            : `Question ${displayedQuestion} of ${total}`;
        dom.scoreDisplay.textContent = `${quizState.correctCount} Correct`;
    }

    /**
     * Rebuilds the progressive question list up through the current question.
     */
    function renderQuestionList() {
        dom.questionList.innerHTML = "";
        const visibleCount = quizState.isFinished
            ? QUIZ_LOCATIONS.length
            : quizState.currentIndex + 1;

        for (let i = 0; i < visibleCount; i += 1) {
            const loc = QUIZ_LOCATIONS[i];
            const result = quizState.results[i];
            const isActive = !quizState.isFinished && i === quizState.currentIndex;

            const item = document.createElement("li");
            item.className = "question-item" + (isActive ? " is-active" : "");

            const promptBar = document.createElement("div");
            promptBar.className = "question-prompt";

            const promptText = document.createElement("span");
            promptText.textContent = `Where is ${loc.name}?`;
            promptBar.appendChild(promptText);

            if (loc.isAssigned) {
                const tag = document.createElement("span");
                tag.className = "question-grid-tag";
                tag.textContent = `Assigned • ${loc.grid}`;
                promptBar.appendChild(tag);
            }

            item.appendChild(promptBar);

            if (result) {
                const feedback = document.createElement("div");
                feedback.className =
                    "question-feedback " + (result.isCorrect ? "is-correct" : "is-wrong");

                const mainMsg = document.createElement("span");
                mainMsg.textContent = result.isCorrect
                    ? "Your answer is correct!!"
                    : "Sorry, wrong location.";
                feedback.appendChild(mainMsg);

                if (!result.isCorrect && typeof result.distanceMeters === "number") {
                    const detail = document.createElement("span");
                    detail.className = "feedback-detail";
                    detail.textContent = `Your double-click was ~${result.distanceMeters} m away (correct area shown in red).`;
                    feedback.appendChild(detail);
                }

                item.appendChild(feedback);
            }

            dom.questionList.appendChild(item);
        }
    }

    function showMapToast(message, isCorrect) {
        if (quizState.toastTimeoutId !== null) {
            window.clearTimeout(quizState.toastTimeoutId);
        }
        dom.mapToast.textContent = message;
        dom.mapToast.className = "map-toast " + (isCorrect ? "is-correct" : "is-wrong");
        quizState.toastTimeoutId = window.setTimeout(function () {
            dom.mapToast.classList.add("hidden");
        }, 2000);
    }

    function triggerStageAnimation(isCorrect) {
        dom.mapStage.classList.remove("pulse-correct", "shake-wrong");
        // Force reflow so repeating the same class restarts the CSS keyframe animation.
        void dom.mapStage.offsetWidth;
        dom.mapStage.classList.add(isCorrect ? "pulse-correct" : "shake-wrong");
    }

    /* ----------------------------------------------------------------------
       5. Map Overlays & Animations (Rectangles, Ripples, Markers, Confetti)
       ---------------------------------------------------------------------- */

    function clearMapOverlays() {
        quizState.animationFrameIds.forEach(function (id) {
            window.cancelAnimationFrame(id);
        });
        quizState.animationFrameIds = [];

        quizState.overlays.forEach(function (overlay) {
            overlay.setMap(null);
        });
        quizState.overlays = [];
    }

    /**
     * Draws an expanding and fading ripple circle on the map at the user's
     * double-click coordinates. Always non-clickable so it never blocks clicks.
     */
    function animateClickRipple(latLng, isCorrect) {
        const color = isCorrect ? "#16a34a" : "#dc2626";
        const ripple = new google.maps.Circle({
            map: quizState.map,
            center: latLng,
            radius: 6,
            strokeColor: color,
            strokeOpacity: 0.9,
            strokeWeight: 2.5,
            fillColor: color,
            fillOpacity: 0.3,
            clickable: false,
            zIndex: 2
        });
        quizState.overlays.push(ripple);

        const start = performance.now();
        const duration = 520;

        function step(now) {
            const progress = Math.min(1, (now - start) / duration);
            ripple.setRadius(6 + progress * 64);
            ripple.setOptions({
                strokeOpacity: 0.9 * (1 - progress),
                fillOpacity: 0.3 * (1 - progress)
            });

            if (progress < 1) {
                const frameId = window.requestAnimationFrame(step);
                quizState.animationFrameIds.push(frameId);
            } else {
                ripple.setMap(null);
            }
        }

        const frameId = window.requestAnimationFrame(step);
        quizState.animationFrameIds.push(frameId);
    }

    /**
     * Draws the green (correct) or red (incorrect) Rectangle over the target
     * building bounds with a smooth reveal pulse animation.
     */
    function drawLocationRectangle(boundsLiteral, isCorrect) {
        const strokeColor = isCorrect ? "#15803d" : "#b91c1c";
        const fillColor = isCorrect ? "#22c55e" : "#ef4444";

        const rectangle = new google.maps.Rectangle({
            map: quizState.map,
            bounds: boundsLiteral,
            strokeColor: strokeColor,
            strokeOpacity: 0.95,
            strokeWeight: 3,
            fillColor: fillColor,
            fillOpacity: 0.05,
            clickable: false,
            zIndex: 1
        });
        quizState.overlays.push(rectangle);

        const start = performance.now();
        const duration = 400;

        function animateReveal(now) {
            const progress = Math.min(1, (now - start) / duration);
            const targetFill = 0.32;
            const pulseWeight = 3 + Math.sin(progress * Math.PI) * 2.5;
            rectangle.setOptions({
                fillOpacity: 0.05 + (targetFill - 0.05) * progress,
                strokeWeight: pulseWeight
            });
            if (progress < 1) {
                const frameId = window.requestAnimationFrame(animateReveal);
                quizState.animationFrameIds.push(frameId);
            } else {
                rectangle.setOptions({ fillOpacity: targetFill, strokeWeight: 2.5 });
            }
        }

        const frameId = window.requestAnimationFrame(animateReveal);
        quizState.animationFrameIds.push(frameId);

        // Place an animated non-clickable marker at the center of the building.
        const centerLatLng = {
            lat: (boundsLiteral.south + boundsLiteral.north) / 2,
            lng: (boundsLiteral.west + boundsLiteral.east) / 2
        };

        const marker = new google.maps.Marker({
            map: quizState.map,
            position: centerLatLng,
            clickable: false,
            animation: isCorrect
                ? google.maps.Animation.BOUNCE
                : google.maps.Animation.DROP,
            icon: {
                path: google.maps.SymbolPath.CIRCLE,
                scale: 6.5,
                fillColor: strokeColor,
                fillOpacity: 1,
                strokeColor: "#ffffff",
                strokeWeight: 2
            }
        });
        quizState.overlays.push(marker);

        if (isCorrect) {
            window.setTimeout(function () {
                marker.setAnimation(null);
            }, 1400);
        }
    }

    /**
     * Launches a short confetti burst over the map stage on high/new-record finishes.
     */
    function launchConfetti() {
        const canvas = dom.confettiCanvas;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = dom.mapStage.clientWidth;
        canvas.height = dom.mapStage.clientHeight;

        const colors = ["#d22030", "#16a34a", "#f59e0b", "#2563eb", "#ffffff"];
        const particles = Array.from({ length: 80 }, function () {
            return {
                x: Math.random() * canvas.width,
                y: -10 - Math.random() * 120,
                vx: (Math.random() - 0.5) * 4,
                vy: 2.5 + Math.random() * 4,
                size: 5 + Math.random() * 6,
                color: colors[Math.floor(Math.random() * colors.length)],
                rotation: Math.random() * Math.PI * 2,
                vRot: (Math.random() - 0.5) * 0.2
            };
        });

        const start = performance.now();
        const duration = 2200;

        function tick(now) {
            const elapsed = now - start;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            particles.forEach(function (p) {
                p.x += p.vx;
                p.y += p.vy;
                p.vy += 0.06;
                p.rotation += p.vRot;

                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rotation);
                ctx.fillStyle = p.color;
                ctx.globalAlpha = Math.max(0, 1 - elapsed / duration);
                ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
                ctx.restore();
            });

            if (elapsed < duration) {
                const frameId = window.requestAnimationFrame(tick);
                quizState.animationFrameIds.push(frameId);
            } else {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
        }

        const frameId = window.requestAnimationFrame(tick);
        quizState.animationFrameIds.push(frameId);
    }

    /* ----------------------------------------------------------------------
       6. Core Quiz Lifecycle & Double-Click Event Handler
       ---------------------------------------------------------------------- */

    function finishQuiz() {
        stopTimer();
        quizState.isFinished = true;

        const total = QUIZ_LOCATIONS.length;
        const accuracy = Math.round((quizState.correctCount / total) * 100);
        const prevBest = loadHighScore();
        const beatRecord = isNewHighScore(quizState.correctCount, quizState.elapsedMs, prevBest);

        if (beatRecord) {
            saveHighScore({
                correct: quizState.correctCount,
                total: total,
                elapsedMs: Math.round(quizState.elapsedMs)
            });
            renderHighScoreDisplay();
        }

        dom.finalHeadline.textContent = `${quizState.correctCount} Correct, ${quizState.wrongCount} Incorrect`;
        dom.finalAccuracy.textContent = `${accuracy}%`;
        dom.finalTime.textContent = formatTime(quizState.elapsedMs);
        dom.newHighScoreBadge.classList.toggle("hidden", !beatRecord);
        dom.finalSummary.classList.remove("hidden");

        updateHud();
        renderQuestionList();

        if (quizState.correctCount >= 4 || beatRecord) {
            launchConfetti();
        }
    }

    /**
     * Handles double-clicks on the locked CSUN Google Map.
     * Checks whether the clicked coordinate falls inside the current target
     * building's LatLngBounds, draws green/red feedback, and advances the quiz.
     * @param {google.maps.MapMouseEvent} event
     */
    function handleMapDoubleClick(event) {
        if (quizState.isFinished || !event || !event.latLng) {
            return;
        }

        const target = QUIZ_LOCATIONS[quizState.currentIndex];
        const sw = new google.maps.LatLng(target.bounds.south, target.bounds.west);
        const ne = new google.maps.LatLng(target.bounds.north, target.bounds.east);
        const targetBounds = new google.maps.LatLngBounds(sw, ne);

        const isCorrect = targetBounds.contains(event.latLng);
        const distanceMeters = isCorrect
            ? 0
            : distanceToBoundsCenterMeters(event.latLng, target.bounds);

        if (isCorrect) {
            quizState.correctCount += 1;
            showMapToast(`Correct! ${target.name}`, true);
        } else {
            quizState.wrongCount += 1;
            showMapToast(`Wrong location — ${target.name} shown in red`, false);
        }

        quizState.results[quizState.currentIndex] = {
            isCorrect: isCorrect,
            distanceMeters: distanceMeters
        };

        animateClickRipple(event.latLng, isCorrect);
        drawLocationRectangle(target.bounds, isCorrect);
        triggerStageAnimation(isCorrect);

        quizState.currentIndex += 1;

        if (quizState.currentIndex >= QUIZ_LOCATIONS.length) {
            finishQuiz();
        } else {
            updateHud();
            renderQuestionList();
        }
    }

    function startQuiz() {
        clearMapOverlays();
        if (dom.confettiCanvas) {
            const ctx = dom.confettiCanvas.getContext("2d");
            if (ctx) {
                ctx.clearRect(0, 0, dom.confettiCanvas.width, dom.confettiCanvas.height);
            }
        }

        quizState.currentIndex = 0;
        quizState.correctCount = 0;
        quizState.wrongCount = 0;
        quizState.results = [];
        quizState.isFinished = false;

        dom.finalSummary.classList.add("hidden");
        dom.newHighScoreBadge.classList.add("hidden");
        dom.mapToast.classList.add("hidden");

        // Re-enforce locked center and zoom on restart.
        if (quizState.map) {
            quizState.map.setCenter(MAP_CONFIG.center);
            quizState.map.setZoom(MAP_CONFIG.zoom);
        }

        renderHighScoreDisplay();
        updateHud();
        renderQuestionList();
        startTimer();
    }

    /* ----------------------------------------------------------------------
       7. Google Maps Initialization & Dynamic Loader
       ---------------------------------------------------------------------- */

    /**
     * Global callback invoked by the Google Maps JavaScript API script.
     */
    window.initMap = function initMap() {
        quizState.map = new google.maps.Map(dom.mapElement, MAP_CONFIG);
        quizState.map.addListener("dblclick", handleMapDoubleClick);
        startQuiz();
    };

    /**
     * Global handler invoked by Google Maps if the supplied API key fails auth.
     */
    window.gm_authFailure = function gmAuthFailure() {
        dom.authErrorBanner.classList.remove("hidden");
    };

    function bindUiEvents() {
        dom.playAgainTopBtn.addEventListener("click", startQuiz);
        dom.playAgainSummaryBtn.addEventListener("click", startQuiz);
        dom.resetHighScoreBtn.addEventListener("click", clearHighScore);
        dom.dismissBannerBtn.addEventListener("click", function () {
            dom.apiKeyBanner.classList.add("hidden");
        });
    }

    function loadGoogleMapsApi() {
        const rawKey = typeof window.GOOGLE_MAPS_API_KEY === "string"
            ? window.GOOGLE_MAPS_API_KEY.trim()
            : "";
        const hasValidLookingKey = rawKey.length > 0 && rawKey !== "YOUR_API_KEY";

        const script = document.createElement("script");
        script.async = true;
        script.defer = true;

        if (hasValidLookingKey) {
            script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(rawKey)}&callback=initMap`;
        } else {
            dom.apiKeyBanner.classList.remove("hidden");
            script.src = "https://maps.googleapis.com/maps/api/js?callback=initMap";
        }

        document.head.appendChild(script);
    }

    // Bootstrap application
    bindUiEvents();
    renderHighScoreDisplay();
    loadGoogleMapsApi();
})();
