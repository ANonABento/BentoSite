'use client';

/**
 * Viewfinder — a project opened over the board. The clicked card grows into
 * a large panel (media on the left, details on the right) and shrinks back
 * into it on close. Media comes in tabs: one gallery for all the images, and
 * a tab each for video, live pages, 3D models and PDFs.
 *
 * While it's open it takes the keyboard: Esc closes, ←/→ step through
 * images, and the board's own keys (WASD, R, /, arrows) are held back.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { m, useReducedMotion } from 'framer-motion';
import { ImageGallery } from './viewers/ImageGallery';
import { EmbedViewer, Fallback, PdfViewer, VideoViewer } from './viewers/FrameViewers';
import { tabsFor, type ViewfinderProject, type ViewfinderTab } from './types';
import { containIn, findMorphSource, measureSource, relative, toMotion, type Box, type MorphSource } from './morph';

const ModelViewer = dynamic(() => import('./viewers/ModelViewer'), {
  ssr: false,
  loading: () => <Fallback text="Loading the 3D viewer…" />,
});

/** A screen rectangle, in px. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ViewfinderProps {
  project: ViewfinderProject;
  /** The card it opened from, to grow out of and shrink back into. */
  origin: ScreenRect | null;
  onClose: () => void;
}

/**
 * The description's markdown renderer (react-markdown and its parser, ~40 KB gz) is its own chunk, kept off the
 * board's first load. The board prefetches it while idle (`prefetchViewfinder`); until it lands the text shows plain.
 */
const loadMarkdown = () => import('react-markdown');
const Markdown = dynamic(loadMarkdown, {
  loading: () => null,
});
export const prefetchViewfinder = () => void loadMarkdown();

const LINK_LABELS = { github: 'Source', docs: 'Write-up', liveDemo: 'Live', site: 'Website' } as const;
/** One curve and length for the panel and the picture flying into it, so they move as one object. */
const EASE = [0.22, 1, 0.36, 1] as const;
const DURATION = 0.42;
/** The ghost frame's corners as it lands; it fades over the gallery's own image, so they barely show. */
const LANDED_RADIUS = 8;

/** The picture filling `frame` (object-fit: cover), for media that isn't a gallery image. */
function coverIn(frame: Box, aspect: number): Box {
  const width = Math.max(frame.width, frame.height * aspect);
  const height = width / aspect;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}

/** Where the ghost lands: its frame on screen, and the picture inside that frame. */
interface Landing {
  frame: Box;
  image: Box;
}

type MorphPhase = 'flying' | 'landed' | 'returning';

/** The public path behind an <img>'s src, through next/image's optimiser URL if it's one. */
function sourcePath(src: string): string {
  const url = new URL(src, window.location.href);
  return url.pathname === '/_next/image' ? (url.searchParams.get('url') ?? url.pathname) : url.pathname;
}

function categoryColor(category: string) {
  return `var(--cat-${category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}, var(--color-ash))`;
}

/** Where the panel sits: centred with a margin, or the whole screen on a phone. Without media it's just the write-up, narrower. */
function panelRect(hasMedia: boolean): ScreenRect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw < 768) return { x: 0, y: 0, width: vw, height: vh };
  const width = Math.min(hasMedia ? 1280 : 620, vw - 64);
  const height = Math.min(hasMedia ? 820 : 680, vh - 64);
  return { x: (vw - width) / 2, y: (vh - height) / 2, width, height };
}

export function Viewfinder({ project, origin, onClose }: ViewfinderProps) {
  const tabs = useMemo(() => tabsFor(project.items), [project.items]);
  const hasMedia = tabs.length > 0;

  // The card's picture morphs into the gallery (see ./morph). Without a card
  // to fly from (deep link, intro job row, no image) or under reduced
  // motion, the panel just grows as before.
  const reduceMotion = useReducedMotion();
  const [source] = useState<MorphSource | null>(() => (reduceMotion || !hasMedia ? null : findMorphSource(project.id, origin)));
  // The gallery opens on the picture that was clicked, when it's one of them, so it lands on itself.
  const [opening] = useState(() => {
    const gallery = tabs.find((t) => t.kind === 'image');
    const path = source ? sourcePath(source.src) : null;
    const index = gallery && path ? gallery.items.findIndex((item) => item.src === path) : -1;
    return index >= 0 && gallery ? { tabKey: gallery.key, imageIndex: index } : { tabKey: tabs[0]?.key, imageIndex: 0 };
  });
  const [tabKey, setTabKey] = useState(opening.tabKey);
  const [imageIndex, setImageIndex] = useState(opening.imageIndex);
  const tab = tabs.find((t) => t.key === tabKey) ?? tabs[0];
  const [target] = useState(() => panelRect(hasMedia));
  const from = origin ?? { x: target.x + target.width * 0.1, y: target.y + target.height * 0.1, width: target.width * 0.8, height: target.height * 0.8 };
  const closeRef = useRef<HTMLButtonElement>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const [phase, setPhase] = useState<MorphPhase>('flying');
  const [returnTo, setReturnTo] = useState<MorphSource | null>(null);
  const [returnFades, setReturnFades] = useState(false);

  // Where it lands: the gallery's image box, measured in the panel, which is laid out at its final size from the start.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!source || !grid) return;
    const box = grid.querySelector<HTMLElement>('[data-morph-target]');
    const el = box ?? grid.querySelector<HTMLElement>('[data-morph-fallback]');
    if (!el) return;
    const g = grid.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const frame = { x: target.x + r.left - g.left, y: target.y + r.top - g.top, width: r.width, height: r.height };
    setLanding({ frame, image: box ? containIn(frame, source.aspect) : coverIn(frame, source.aspect) });
  }, [source, target]);

  // The card's own picture is "in" the viewfinder meanwhile, so its slot shows empty.
  useEffect(() => {
    if (!source) return;
    const { img } = source;
    img.style.setProperty('visibility', 'hidden');
    return () => {
      img.style.removeProperty('visibility');
    };
  }, [source]);

  // Landed: once the gallery's image is ready under the ghost, the ghost fades.
  const land = useCallback(() => {
    const done = () => setPhase((p) => (p === 'flying' ? 'landed' : p));
    const img = gridRef.current?.querySelector<HTMLImageElement>('[data-morph-target] img');
    if (!img || img.complete) return done();
    img.addEventListener('load', done, { once: true });
    window.setTimeout(done, 700);
  }, []);

  // Take the keyboard from the board while open.
  const gallery = tab?.kind === 'image' ? tab.items.length : 0;
  // It lets go as soon as it starts closing (the exit animation keeps it
  // mounted a moment longer), and never holds back ⌘/Ctrl shortcuts.
  const closing = useRef(false);
  const close = useCallback(() => {
    closing.current = true;
    // Fly back to where the card draws its picture now (no longer hovered, it may have settled).
    const back = source?.img.isConnected ? measureSource(source.img) : null;
    if (back && landing) {
      setReturnTo(back);
      // Showing another image or tab than the one it flew in as: the card's picture fades in on the way back.
      setReturnFades(imageIndex !== opening.imageIndex || tab?.key !== opening.tabKey);
      setPhase('returning');
    }
    onClose();
  }, [onClose, source, landing, imageIndex, tab, opening]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (closing.current || event.key === 'Tab' || event.metaKey || event.ctrlKey) return;
      event.stopPropagation();
      if (event.key === 'Escape') close();
      if (gallery > 1 && event.key === 'ArrowRight') setImageIndex((i) => (i + 1) % gallery);
      if (gallery > 1 && event.key === 'ArrowLeft') setImageIndex((i) => (i - 1 + gallery) % gallery);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close, gallery]);

  useEffect(() => closeRef.current?.focus({ preventScroll: true }), []);

  const links = (Object.keys(LINK_LABELS) as (keyof typeof LINK_LABELS)[]).filter((key) => project.links[key]);
  const hue = categoryColor(project.category);

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={project.name}>
      <m.div
        className="absolute inset-0 bg-lacquer/75 backdrop-blur-[2px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        onClick={close}
      />
      <m.div
        className="absolute overflow-hidden bg-cell shadow-[0_30px_80px_rgb(0_0_0/0.6)]"
        style={{ borderRadius: 18 }}
        initial={{ left: from.x, top: from.y, width: from.width, height: from.height }}
        animate={{ left: target.x, top: target.y, width: target.width, height: target.height }}
        exit={{ left: from.x, top: from.y, width: from.width, height: from.height, opacity: origin ? 1 : 0 }}
        transition={{ duration: DURATION, ease: EASE }}
      >
        {/* Laid out at the final size, so growing never reflows it. While the ghost flies, the gallery's own image waits under it. */}
        <div
          ref={gridRef}
          className={`grid h-full gap-1.5 p-1.5 ${
            hasMedia ? 'max-md:grid-rows-[minmax(0,45%)_minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_minmax(0,380px)]' : ''
          } ${source && landing && phase !== 'landed' ? '[&_[data-morph-target]_img]:opacity-0' : ''}`}
          style={{ width: target.width, height: target.height }}
        >
          {/* Media */}
          {hasMedia && (
            <section className="flex min-h-0 flex-col overflow-hidden rounded-[13px] bg-lacquer">
              {tabs.length > 1 && (
                <nav className="flex shrink-0 gap-1 p-2" aria-label="Media">
                  {tabs.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => setTabKey(t.key)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        t.key === tab?.key ? 'bg-orange text-lacquer' : 'bg-cell-raised text-ash hover:text-rice'
                      }`}
                    >
                      {t.label}
                      {t.kind === 'image' && t.items.length > 1 ? <span className="ml-1 opacity-60">{t.items.length}</span> : null}
                    </button>
                  ))}
                </nav>
              )}
              <div className="min-h-0 flex-1" data-morph-fallback>
                {tab ? (
                  <TabViewer tab={tab} project={project} imageIndex={imageIndex} onImageIndex={setImageIndex} />
                ) : (
                  <Fallback text="Nothing to show for this one yet." />
                )}
              </div>
            </section>
          )}

          {/* Details */}
          <section className="flex min-h-0 flex-col overflow-hidden rounded-[13px] bg-cell">
            <header className="flex shrink-0 items-start justify-between gap-3 p-5 pb-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[0.7rem] font-medium uppercase tracking-[0.08em]" style={{ color: hue }}>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: hue }} />
                  {project.category}
                </p>
                <h2 className="mt-2 text-2xl font-semibold leading-tight tracking-tight">{project.name}</h2>
                <p className="mt-1 font-crt text-lg leading-none text-ash">
                  {project.status === 'In Progress' ? <span className="text-purple">wip</span> : project.date.toLowerCase()}
                  {project.context && project.context !== 'Personal' ? ` · ${project.context.toLowerCase()}` : ''}
                </p>
                {project.award && <p className="mt-2 text-sm text-orange">★ {project.award}</p>}
              </div>
              <button
                ref={closeRef}
                onClick={close}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cell-raised text-ash hover:bg-orange hover:text-lacquer"
                aria-label="Close"
                title="Close (Esc)"
              >
                ✕
              </button>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5" data-wheel-scroll>
              {links.length > 0 && (
                <div className="mb-4 flex flex-wrap gap-2 text-sm">
                  {links.map((key, i) => (
                    <a
                      key={key}
                      href={project.links[key]}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={
                        i === 0
                          ? 'rounded-full bg-rice px-3.5 py-1.5 font-medium text-lacquer hover:bg-orange'
                          : 'rounded-full border border-wall px-3.5 py-1.5 hover:border-ash'
                      }
                    >
                      {LINK_LABELS[key]} ↗
                    </a>
                  ))}
                </div>
              )}
              <div className="prose-bento text-[0.95rem] leading-relaxed">
                <Markdown>{project.description}</Markdown>
              </div>
              <ul className="mt-5 flex flex-wrap gap-1.5">
                {project.technologies.map((tech) => (
                  <li key={tech} className="rounded-md bg-cell-raised px-2 py-0.5 font-crt text-base leading-tight text-ash">
                    {tech.toLowerCase()}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      </m.div>

      {source && landing && (
        <MorphGhost source={source} landing={landing} phase={phase} returnTo={returnTo} returnFades={returnFades} onLanded={land} />
      )}
    </div>
  );
}

/**
 * The card's picture in flight: a frame (the crop) and the picture inside
 * it, animated separately so the crop opens out from the card's framing to
 * the whole image. Sits above the panel and never takes the pointer.
 */
function MorphGhost({
  source,
  landing,
  phase,
  returnTo,
  returnFades,
  onLanded,
}: {
  source: MorphSource;
  landing: Landing;
  phase: MorphPhase;
  returnTo: MorphSource | null;
  returnFades: boolean;
  onLanded: () => void;
}) {
  const back = returnTo ?? source;
  const flight = { duration: DURATION, ease: EASE };
  const returning = phase === 'returning';
  return (
    <m.div
      aria-hidden
      className="pointer-events-none absolute overflow-hidden"
      initial={{ ...toMotion(source.clip), borderRadius: source.radius, opacity: 1 }}
      animate={{
        ...toMotion(landing.frame),
        borderRadius: LANDED_RADIUS,
        opacity: phase === 'landed' ? 0 : 1,
        transition: { ...flight, opacity: { duration: 0.2 } },
      }}
      exit={{
        ...toMotion(back.clip),
        borderRadius: back.radius,
        opacity: returning ? 1 : 0,
        transition: { ...flight, opacity: { duration: returning && returnFades ? DURATION * 0.5 : 0 } },
      }}
      onAnimationComplete={() => {
        if (phase === 'flying') onLanded();
      }}
    >
      <m.img
        src={source.src}
        alt=""
        draggable={false}
        className="absolute max-w-none object-cover"
        style={{ objectPosition: source.objectPosition }}
        initial={{ ...toMotion(relative(source.image, source.clip)), filter: source.filter }}
        animate={{ ...toMotion(landing.image), filter: 'brightness(1) saturate(1)', transition: flight }}
        exit={{ ...toMotion(relative(back.image, back.clip)), filter: back.filter, transition: flight }}
      />
    </m.div>
  );
}

function TabViewer({
  tab,
  project,
  imageIndex,
  onImageIndex,
}: {
  tab: ViewfinderTab;
  project: ViewfinderProject;
  imageIndex: number;
  onImageIndex: (index: number) => void;
}) {
  const item = tab.items[0];
  switch (tab.kind) {
    case 'image':
      return <ImageGallery images={tab.items} index={imageIndex} onIndex={onImageIndex} alt={project.name} />;
    case 'video':
      return <VideoViewer src={item.src} />;
    case 'embed':
      return <EmbedViewer src={item.src} title={`${project.name}: ${tab.label}`} />;
    case 'pdf':
      return <PdfViewer src={item.src} title={`${project.name}: ${tab.label}`} />;
    case 'model':
      return <ModelViewer src={item.src} />;
  }
}
