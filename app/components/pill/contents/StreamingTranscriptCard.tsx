import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface StreamingTranscriptCardProps {
  committed: string
  partial: string
  isStreaming: boolean
  exiting: boolean
  startedAt: number | null
  accentColor?: string
  onMouseEnter: () => void
  onMouseLeave: () => void
}

const CARD_WIDTH = 380
const SCROLL_MAX_HEIGHT = 132
const AUTO_SCROLL_THRESHOLD_PX = 22

const CARD_STYLES = `
  @keyframes itoCardEnter {
    from {
      opacity: 0;
      transform: translateY(8px) scale(0.975);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  @keyframes itoWordReveal {
    from {
      opacity: 0;
      transform: translateY(3px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes itoStreamCaret {
    0%, 100% {
      opacity: 0.25;
    }
    50% {
      opacity: 0.85;
    }
  }

  @keyframes itoLivePulse {
    0%, 100% {
      opacity: 0.55;
      transform: scale(1);
    }
    50% {
      opacity: 1;
      transform: scale(1.25);
    }
  }

  [data-ito-stream-scroll]::-webkit-scrollbar {
    width: 4px;
  }

  [data-ito-stream-scroll]::-webkit-scrollbar-track {
    background: transparent;
  }

  [data-ito-stream-scroll]::-webkit-scrollbar-thumb {
    background: rgba(251, 250, 249, 0.16);
    border-radius: 999px;
  }

  [data-ito-stream-scroll]::-webkit-scrollbar-thumb:hover {
    background: rgba(251, 250, 249, 0.28);
  }

  @media (prefers-reduced-motion: reduce) {
    [data-ito-stream-card],
    [data-ito-stream-word],
    [data-ito-stream-caret],
    [data-ito-live-dot] {
      animation: none !important;
      transition-duration: 120ms !important;
    }
  }
`

function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

/**
 * Superwhisper / Wispr Flow-inspired floating transcript card rendered above
 * the compact pill during TinyASR live streaming.
 *
 * Uses 100% inline styles (the pill window does not load Tailwind/app.css).
 * Grows organically up to `SCROLL_MAX_HEIGHT`, then smooth-scrolls to follow
 * incoming speech with a soft top fade mask while preserving manual scrolling.
 */
export const StreamingTranscriptCard: React.FC<
  StreamingTranscriptCardProps
> = ({
  committed,
  partial,
  isStreaming,
  exiting,
  startedAt,
  accentColor = '#FBFAF9',
  onMouseEnter,
  onMouseLeave,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const [canScrollTop, setCanScrollTop] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0,
  )

  const committedClean = committed.replace(/\s+/g, ' ').trim()
  const partialClean = partial.replace(/\s+/g, ' ').trim()
  const fullText = [committedClean, partialClean].filter(Boolean).join(' ')

  // Tick once per second while actively streaming; freeze at final duration on Done.
  useEffect(() => {
    const origin = startedAt ?? Date.now()
    const update = () =>
      setElapsedSec(Math.max(0, Math.floor((Date.now() - origin) / 1000)))
    update()
    if (!isStreaming) return
    const timer = setInterval(update, 500)
    return () => clearInterval(timer)
  }, [isStreaming, startedAt])

  // Track whether the user manually scrolled up to read earlier lines.
  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distanceFromBottom <= AUTO_SCROLL_THRESHOLD_PX
    setCanScrollTop(el.scrollTop > 4)
  }

  // Smoothly scroll down as new words stream in, unless the user scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (stickToBottomRef.current) {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: 'smooth',
      })
    }
    setCanScrollTop(el.scrollTop > 4 || el.scrollHeight > el.clientHeight + 2)
  }, [committedClean, partialClean])

  // Re-arm auto-scroll whenever a fresh streaming session starts.
  useEffect(() => {
    if (isStreaming && !fullText) {
      stickToBottomRef.current = true
    }
  }, [isStreaming, fullText])

  if (!fullText) return null

  const committedWords = committedClean ? committedClean.split(' ') : []
  const partialWords = partialClean ? partialClean.split(' ') : []

  // Top fade mask softens older scrolled lines into the glass surface.
  const scrollMask = canScrollTop
    ? 'linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.72) 14%, #000 28%, #000 100%)'
    : undefined

  return (
    <>
      <style>{CARD_STYLES}</style>
      <div
        data-ito-stream-card="true"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        style={{
          width: `${CARD_WIDTH}px`,
          maxWidth: 'calc(100vw - 24px)',
          borderRadius: '18px',
          padding: '10px 14px 12px 14px',
          background:
            'linear-gradient(180deg, rgba(26, 25, 24, 0.92) 0%, rgba(16, 15, 14, 0.94) 100%)',
          backdropFilter: 'blur(22px)',
          WebkitBackdropFilter: 'blur(22px)',
          boxShadow: [
            '0 18px 42px rgba(0, 0, 0, 0.52)',
            '0 4px 14px rgba(0, 0, 0, 0.34)',
            '0 0 0 1px rgba(251, 250, 249, 0.09)',
            'inset 0 1px 0 rgba(251, 250, 249, 0.08)',
          ].join(', '),
          boxSizing: 'border-box',
          pointerEvents: 'auto',
          userSelect: 'text',
          animation: exiting
            ? undefined
            : 'itoCardEnter 260ms cubic-bezier(0.16, 1, 0.3, 1) both',
          opacity: exiting ? 0 : 1,
          transform: exiting
            ? 'translateY(6px) scale(0.985)'
            : 'translateY(0) scale(1)',
          transition:
            'opacity 260ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
          willChange: 'opacity, transform',
        }}
      >
        {/* Minimal status bar: live indicator + tabular word counter */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '6px',
            userSelect: 'none',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '10px',
              fontWeight: 600,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: isStreaming
                ? 'rgba(251, 250, 249, 0.62)'
                : 'rgba(251, 250, 249, 0.92)',
              transition: 'color 260ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <span
              data-ito-live-dot="true"
              style={{
                width: '5px',
                height: '5px',
                borderRadius: '50%',
                backgroundColor: accentColor,
                boxShadow: isStreaming
                  ? `0 0 8px ${accentColor}`
                  : `0 0 4px ${accentColor}88`,
                animation: isStreaming
                  ? 'itoLivePulse 1.35s ease-in-out infinite'
                  : undefined,
                transition: 'box-shadow 260ms ease',
              }}
            />
            {isStreaming ? 'Live' : 'Done'}
          </span>

          <span
            style={{
              fontSize: '10.5px',
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '0.02em',
              color: isStreaming
                ? 'rgba(251, 250, 249, 0.56)'
                : 'rgba(251, 250, 249, 0.82)',
              transition: 'color 260ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {formatElapsed(elapsedSec)}
          </span>
        </div>

        {/* Auto-scrolling transcript viewport with top fade mask */}
        <div
          ref={scrollRef}
          data-ito-stream-scroll="true"
          onScroll={handleScroll}
          style={{
            maxHeight: `${SCROLL_MAX_HEIGHT}px`,
            overflowY: 'auto',
            overflowX: 'hidden',
            paddingRight: '4px',
            maskImage: scrollMask,
            WebkitMaskImage: scrollMask,
            scrollBehavior: 'smooth',
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: '13px',
              fontWeight: 420,
              lineHeight: 1.52,
              letterSpacing: '-0.01em',
              color: '#FBFAF9',
              textWrap: 'pretty',
              wordBreak: 'break-word',
              // Reduced opacity while streaming, smoothly restored to 1 once done
              opacity: isStreaming ? 0.68 : 1,
              transition: 'opacity 300ms cubic-bezier(0.22, 1, 0.36, 1)',
              willChange: 'opacity',
            }}
          >
            {committedWords.map((word, index) => (
              <span
                key={`c-${index}`}
                data-ito-stream-word="true"
                style={{
                  display: 'inline',
                  animation:
                    index >= committedWords.length - 4 && isStreaming
                      ? 'itoWordReveal 180ms cubic-bezier(0.22, 1, 0.36, 1) both'
                      : undefined,
                }}
              >
                {index > 0 ? ' ' : ''}
                {word}
              </span>
            ))}

            {partialWords.length > 0 && (
              <span
                style={{
                  opacity: isStreaming ? 0.66 : 1,
                  transition: 'opacity 300ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                {committedWords.length > 0 ? ' ' : ''}
                {partialWords.map((word, index) => (
                  <span
                    key={`p-${index}-${word}`}
                    data-ito-stream-word="true"
                    style={{
                      display: 'inline',
                      animation:
                        'itoWordReveal 160ms cubic-bezier(0.22, 1, 0.36, 1) both',
                    }}
                  >
                    {index > 0 ? ' ' : ''}
                    {word}
                  </span>
                ))}
              </span>
            )}

            {isStreaming && (
              <span
                data-ito-stream-caret="true"
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: '2px',
                  height: '13px',
                  marginLeft: '3px',
                  verticalAlign: '-2px',
                  borderRadius: '1px',
                  backgroundColor: accentColor,
                  animation: 'itoStreamCaret 0.95s ease-in-out infinite',
                }}
              />
            )}
          </p>
        </div>
      </div>
    </>
  )
}
