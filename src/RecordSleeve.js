import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { fetchTracklist } from "./iTunesApi";

const DRAG_THRESHOLD = 10;

const RecordSleeve = ({ record, placeholder, isActive }) => {
  const [isFlipped, setIsFlipped] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | loading | loaded | not-found | error
  const [trackData, setTrackData] = useState(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  const pointerStartRef = useRef(null);
  const touchStartRef = useRef(null);
  const bodyRef = useRef(null);
  const listRef = useRef(null);
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const [containerVersion, setContainerVersion] = useState(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reset flip state when navigating to another slide or closing modal
  useEffect(() => {
    if (!isActive) {
      setIsFlipped(false);
    }
  }, [isActive]);

  const loadTracks = useCallback(() => {
    if (Array.isArray(record.tracklist) && record.tracklist.length > 0) {
      const tracks = record.tracklist.map((t, idx) => ({
        id: t.id || idx + 1,
        disc: t.disc || 1,
        number: t.number || t.position || idx + 1,
        name: t.name || t.title || "",
        duration: t.duration || "",
      }));
      const discCount = new Set(tracks.map((t) => t.disc)).size;
      setTrackData({ tracks, discCount, collectionName: record.album });
      setStatus("loaded");
      return;
    }

    const reqId = ++requestIdRef.current;
    setStatus("loading");

    fetchTracklist(record.artist, record.album)
      .then((data) => {
        if (!isMountedRef.current || requestIdRef.current !== reqId) return;
        if (data && data.tracks && data.tracks.length > 0) {
          setTrackData(data);
          setStatus("loaded");
        } else {
          setStatus("not-found");
        }
      })
      .catch(() => {
        if (!isMountedRef.current || requestIdRef.current !== reqId) return;
        setStatus("error");
      });
  }, [record]);

  // Fetch tracklist on first flip
  useEffect(() => {
    if (isFlipped && status === "idle") {
      loadTracks();
    }
  }, [isFlipped, status, loadTracks]);

  // Build display items (inserting disc headers for multi-disc releases)
  const displayItems = useMemo(() => {
    if (!trackData || !trackData.tracks) return [];
    const items = [];
    let currentDisc = null;
    for (const track of trackData.tracks) {
      if (trackData.discCount > 1 && track.disc !== currentDisc) {
        currentDisc = track.disc;
        items.push({
          type: "disc",
          id: `disc-${track.disc}`,
          label: `Disc ${track.disc}`,
        });
      }
      items.push({ type: "track", ...track });
    }
    return items;
  }, [trackData]);

  // Observe container resize so text sizing stays crisp on flip zoom / mobile rotation
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;

    let rafId = null;
    const bump = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        setContainerVersion((v) => v + 1);
      });
    };

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(bump);
      observer.observe(el);
      return () => {
        observer.disconnect();
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    window.addEventListener("resize", bump);
    return () => {
      window.removeEventListener("resize", bump);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // Dynamically size font & columns to fit available sleeve area cleanly
  useLayoutEffect(() => {
    const bodyEl = bodyRef.current;
    const listEl = listRef.current;
    if (!bodyEl || !listEl || status !== "loaded" || displayItems.length === 0) {
      setIsOverflowing(false);
      return;
    }

    const W = bodyEl.clientWidth;
    const H = bodyEl.clientHeight;
    if (W === 0 || H === 0) return;

    const itemCount = displayItems.length;

    // Choose 2 columns for dense albums when the sleeve is wide enough for >=14px text
    const useTwoCols = W >= 380 && itemCount >= 13;
    const cols = useTwoCols ? 2 : 1;
    let rows = Math.ceil(itemCount / cols);
    if (cols === 2 && displayItems[rows - 1]?.type === "disc") {
      rows += 1;
    }

    const isCompact = W < 300;
    const maxFont = isCompact ? 19 : 24;
    const minFont = 14;

    // Estimate starting font size inversely proportional to row count
    const rowMultiplier = cols === 2 ? 1.52 : 1.62;
    const rawIdeal = (H * 0.92) / (rows * rowMultiplier);
    let fontSize = Math.max(minFont, Math.min(maxFont, rawIdeal));
    fontSize = Math.round(fontSize * 2) / 2;

    const applyMetrics = (size) => {
      // Scale vertical padding/gap smoothly with font size
      const density = Math.min(1, Math.max(0, (size - minFont) / (maxFont - minFont)));
      const rowGap = (3 + density * 6).toFixed(1);
      const lineHeight = (1.2 + density * 0.14).toFixed(2);

      listEl.style.setProperty("--track-font-size", `${size}px`);
      listEl.style.setProperty("--track-row-gap", `${rowGap}px`);
      listEl.style.setProperty("--track-line-height", lineHeight);
      listEl.style.setProperty("--track-cols", String(cols));
      listEl.style.setProperty("--track-rows", String(rows));
    };

    applyMetrics(fontSize);

    // Shrink smoothly if wrapped track titles still exceed available height
    let guard = 0;
    while (listEl.scrollHeight > H + 1 && fontSize > minFont && guard < 30) {
      fontSize = Math.max(minFont, Math.round((fontSize - 0.5) * 2) / 2);
      applyMetrics(fontSize);
      guard++;
    }

    const overflows = listEl.scrollHeight > H + 2;
    setIsOverflowing(overflows);

    // Vertically center spacious short tracklists; top-align overflowing ones
    listEl.style.marginTop = overflows ? "0" : "auto";
    listEl.style.marginBottom = overflows ? "0" : "auto";
  }, [status, displayItems, trackData, isFlipped, containerVersion]);

  const handlePointerDown = (e) => {
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e) => {
    if (pointerStartRef.current) {
      const dx = e.clientX - pointerStartRef.current.x;
      const dy = e.clientY - pointerStartRef.current.y;
      pointerStartRef.current = null;
      if (Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        return; // Ignore swipe/scroll gestures
      }
    }
    e.stopPropagation();
    setIsFlipped((prev) => !prev);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      setIsFlipped((prev) => !prev);
    }
  };

  const handleRetry = (e) => {
    e.stopPropagation();
    loadTracks();
  };

  // Let vertical scrolling inside long tracklists work smoothly without dragging react-slick
  const handleBodyTouchStart = (e) => {
    if (!isOverflowing || !e.touches || !e.touches[0]) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handleBodyTouchMove = (e) => {
    if (!isOverflowing || !touchStartRef.current || !e.touches || !e.touches[0]) {
      return;
    }
    const dx = Math.abs(e.touches[0].clientX - touchStartRef.current.x);
    const dy = Math.abs(e.touches[0].clientY - touchStartRef.current.y);
    if (dy > dx) {
      e.stopPropagation();
    }
  };

  return (
    <div
      className={`sleeve-scene${isFlipped ? " is-flipped" : ""}`}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label={
        isFlipped
          ? `Show album cover for ${record.album}`
          : `Show track listing for ${record.album}`
      }
      aria-pressed={isFlipped}
    >
      <div className="sleeve-card">
        {/* Front: Album Artwork */}
        <div className="sleeve-face sleeve-face--front">
          <img
            loading="lazy"
            alt={`${record.album} by ${record.artist}`}
            src={record.cover_image || placeholder}
            onError={(e) => (e.target.src = placeholder)}
            draggable={false}
          />
          <span className="sleeve-hint" aria-hidden="true">
            <span className="material-symbols-rounded">queue_music</span>
          </span>
        </div>

        {/* Back: Track Listing */}
        <div className="sleeve-face sleeve-face--back">
          <img
            className="tracklist__bg"
            alt=""
            aria-hidden="true"
            src={record.cover_image || placeholder}
            onError={(e) => (e.target.src = placeholder)}
            draggable={false}
          />
          <div className="tracklist__scrim" aria-hidden="true" />

          <div
            ref={bodyRef}
            className={`tracklist__body${isOverflowing ? " tracklist__body--scrollable" : ""}`}
            onTouchStart={handleBodyTouchStart}
            onTouchMove={handleBodyTouchMove}
          >
            {status === "loading" && (
              <div className="tracklist__state">
                <span className="material-symbols-rounded tracklist__spinner">
                  progress_activity
                </span>
                <span>Loading tracks…</span>
              </div>
            )}

            {status === "not-found" && (
              <div className="tracklist__state">
                <span className="material-symbols-rounded">album</span>
                <span>Track listing unavailable</span>
              </div>
            )}

            {status === "error" && (
              <div className="tracklist__state">
                <span className="material-symbols-rounded">wifi_off</span>
                <span>Couldn&apos;t load tracks</span>
                <button
                  type="button"
                  className="tracklist__retry"
                  onClick={handleRetry}
                >
                  Retry
                </button>
              </div>
            )}

            {status === "loaded" && displayItems.length > 0 && (
              <ol ref={listRef} className="tracklist__list">
                {displayItems.map((item) =>
                  item.type === "disc" ? (
                    <li
                      key={item.id}
                      className="tracklist__disc"
                      aria-label={item.label}
                    >
                      {item.label}
                    </li>
                  ) : (
                    <li key={item.id} className="tracklist__item">
                      <span className="tracklist__num">
                        {String(item.number).padStart(2, "0")}
                      </span>
                      <span className="tracklist__title">{item.name}</span>
                    </li>
                  ),
                )}
              </ol>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default RecordSleeve;
