'use client';

/**
 * IsoCity — the board as a city: one copy of the tile from layout.json,
 * every card a block standing in the tray. Headliners (bigger cards) are
 * taller, and an award adds a storey. Each block's roof is its cover; its
 * edges carry its category's hue. A lamp follows the pointer across the
 * roofs. Filtering raises the matches and sinks the rest into the tray.
 * Clicking a block flies the camera to it and opens it.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Edges, Html, MapControls } from '@react-three/drei';
import {
  CanvasTexture,
  Color,
  MathUtils,
  MeshStandardMaterial,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Group,
  type OrthographicCamera,
  type PointLight,
  type Texture,
} from 'three';
import type { MapControls as MapControlsImpl } from 'three-stdlib';
import type { ProjectCardData } from '@/components/BentoGrid';

export interface IsoBlock {
  id: string;
  kind: 'project' | 'intro' | 'contact' | 'search';
  col: number;
  row: number;
  w: number;
  h: number;
  card?: ProjectCardData;
}

/** The space between blocks, in cells: the tray's walls. */
const GAP = 0.09;
/** How long the city takes to rise on load, and the stagger across it. */
const RISE_MS = 700;
const RISE_STAGGER_MS = 500;

const LACQUER = '#0e0b0a';
const WALL = '#2a2421';
const SIDE = '#6a564d';
const ORANGE = '#e8823f';

const CATEGORY_HUES: Record<string, string> = {
  ai: '#b39dfb',
  robotics: '#f0915a',
  hardware: '#f2c14e',
  software: '#6cc9a4',
  'developer-tools': '#6db8e3',
  games: '#f28aa5',
};

export function categoryHue(category?: string): string {
  if (!category) return '#a39a90';
  return CATEGORY_HUES[category.toLowerCase().replace(/[^a-z0-9]+/g, '-')] ?? '#a39a90';
}

function blockHeight(block: IsoBlock): number {
  if (block.kind === 'search') return 0.28;
  if (block.kind === 'contact') return 0.42;
  if (block.kind === 'intro') return 0.6;
  return 0.35 + 0.3 * Math.sqrt(block.w * block.h) + (block.card?.award ? 0.3 : 0);
}

/** A cover through Next's image optimizer, small enough for a roof. */
function roofUrl(src: string, cells: number): string {
  const width = cells >= 3 ? 1080 : 640;
  return `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=70`;
}

interface Fonts {
  sans: string;
  crt: string;
  mark: string;
}

function readFonts(): Fonts {
  const vars = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => vars.getPropertyValue(name).trim() || fallback;
  return {
    sans: pick('--font-instrument', 'ui-sans-serif, system-ui, sans-serif'),
    crt: pick('--font-vt323', 'ui-monospace, monospace'),
    mark: pick('--font-orbitron', 'ui-sans-serif, sans-serif'),
  };
}

/** A roof drawn in a 2D canvas: the intro, contact and search plinths, and projects with no cover yet. */
function drawnRoof(block: IsoBlock, fonts: Fonts, lines: { name: string; title: string; email: string }): Texture {
  const scale = 256;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(block.w * scale);
  canvas.height = Math.round(block.h * scale);
  const ctx = canvas.getContext('2d')!;
  const { width: cw, height: ch } = canvas;
  const pad = 36;

  if (block.kind === 'search') {
    ctx.fillStyle = ORANGE;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = LACQUER;
    ctx.font = `64px ${fonts.crt}`;
    ctx.fillText('> search', pad, ch / 2 + 20);
  } else if (block.kind === 'intro') {
    ctx.fillStyle = '#171312';
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = '#f2ece2';
    ctx.font = `600 96px ${fonts.sans}`;
    ctx.fillText(lines.name, pad, 140);
    ctx.fillStyle = '#a39a90';
    ctx.font = `40px ${fonts.sans}`;
    ctx.fillText(lines.title, pad, 210);
    ctx.fillStyle = ORANGE;
    ctx.font = `44px ${fonts.crt}`;
    ctx.fillText('robots + the software that runs them', pad, ch - pad - 10);
  } else if (block.kind === 'contact') {
    ctx.fillStyle = '#171312';
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = '#a39a90';
    ctx.font = `36px ${fonts.sans}`;
    ctx.fillText('Get in touch', pad, 80);
    ctx.fillStyle = '#f6f3ec';
    ctx.font = `56px ${fonts.crt}`;
    ctx.fillText(`> ${lines.email}`, pad, 170);
  } else {
    // A project with no cover: a CRT screen with its name.
    const glow = ctx.createRadialGradient(cw / 2, ch / 2, 10, cw / 2, ch / 2, Math.max(cw, ch) * 0.7);
    glow.addColorStop(0, '#1a1614');
    glow.addColorStop(1, '#0a0909');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = '#f6f3ec';
    ctx.font = `64px ${fonts.crt}`;
    ctx.textAlign = 'center';
    ctx.fillText(`> ${block.card?.title.toLowerCase() ?? block.id}`, cw / 2, ch / 2 + 20, cw - pad * 2);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Crops a loaded cover onto the roof like `object-fit: cover`, about the card's focal point and zoom. */
function coverCrop(texture: Texture, block: IsoBlock) {
  const image = texture.image as HTMLImageElement;
  const imageAspect = image.width / image.height;
  const roofAspect = (block.w - GAP) / (block.h - GAP);
  const [fx, fy] = (block.card?.look?.focus ?? [50, 50]).map((v) => v / 100);
  const zoom = block.card?.look?.zoom ?? 1;
  let rx = 1;
  let ry = 1;
  if (imageAspect > roofAspect) rx = roofAspect / imageAspect;
  else ry = imageAspect / roofAspect;
  rx /= zoom;
  ry /= zoom;
  texture.repeat.set(rx, ry);
  texture.offset.set((1 - rx) * fx, (1 - ry) * (1 - fy));
}

function useRoof(block: IsoBlock, fonts: Fonts | null, lines: { name: string; title: string; email: string }) {
  const src = block.card ? (block.card.look?.image ?? block.card.thumbnail) : undefined;
  const drawn = useMemo(() => (fonts && !src ? drawnRoof(block, fonts, lines) : null), [block, fonts, src, lines]);
  const [loaded, setLoaded] = useState<Texture | null>(null);
  useEffect(() => {
    if (!src) return;
    let alive = true;
    new TextureLoader().load(roofUrl(src, block.w * block.h), (texture) => {
      if (!alive) return texture.dispose();
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 8;
      coverCrop(texture, block);
      setLoaded(texture);
    });
    return () => {
      alive = false;
    };
  }, [src, block]);
  useEffect(() => () => drawn?.dispose(), [drawn]);
  useEffect(() => () => loaded?.dispose(), [loaded]);
  return src ? loaded : drawn;
}

interface BlockProps {
  block: IsoBlock;
  center: { x: number; z: number };
  fonts: Fonts | null;
  lines: { name: string; title: string; email: string };
  /** Whether the filter keeps it; the rest sink into the tray. */
  passes: boolean;
  riseDelay: number;
  hovered: boolean;
  onHover: (id: string | null) => void;
  onLamp: (point: Vector3) => void;
  onOpen: (block: IsoBlock, top: Vector3) => void;
}

function Block({ block, center, fonts, lines, passes, riseDelay, hovered, onHover, onLamp, onOpen }: BlockProps) {
  const group = useRef<Group>(null);
  const height = blockHeight(block);
  const roof = useRoof(block, fonts, lines);
  const hue = block.kind === 'project' ? categoryHue(block.card?.category) : block.kind === 'search' ? ORANGE : '#a39a90';
  const x = block.col + block.w / 2 - center.x;
  const z = block.row + block.h / 2 - center.z;
  const born = useRef<number | null>(null);

  const materials = useMemo(() => {
    const side = new MeshStandardMaterial({ color: SIDE, roughness: 0.55, metalness: 0.05 });
    const top = new MeshStandardMaterial({ map: roof, color: roof ? '#ffffff' : '#171312', roughness: 0.7 });
    // Box faces: +x, -x, +y (the roof), -y, +z, -z.
    return [side, side, top, side, side, side];
  }, [roof]);
  useEffect(() => () => materials.forEach((m) => m.dispose()), [materials]);

  useFrame(({ clock }, dt) => {
    const g = group.current;
    if (!g) return;
    const now = clock.elapsedTime * 1000;
    born.current ??= now;
    // Rise out of the tray on load.
    const t = MathUtils.clamp((now - born.current - riseDelay) / RISE_MS, 0, 1);
    const rise = 1 - (1 - t) ** 3;
    g.scale.y = Math.max(0.001, rise);
    const goal = !passes ? -height * 0.8 : hovered ? 0.3 : 0;
    g.position.y = MathUtils.damp(g.position.y, goal, 10, dt);
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    // A drag that ends on a block pans the city; it doesn't open it.
    if (event.delta > 4 || !passes) return;
    event.stopPropagation();
    onOpen(block, new Vector3(x, height, z));
  };

  return (
    <group position={[x, 0, z]}>
      <group ref={group}>
        <mesh
          position={[0, height / 2, 0]}
          material={materials}
          castShadow
          receiveShadow
          onPointerOver={(event) => {
            event.stopPropagation();
            if (passes) onHover(block.id);
          }}
          onPointerOut={() => onHover(null)}
          onPointerMove={(event) => onLamp(event.point)}
          onClick={handleClick}
        >
          <boxGeometry args={[block.w - GAP, height, block.h - GAP]} />
          <Edges threshold={15} color={hue} transparent opacity={hovered ? 1 : passes ? 0.55 : 0.1} />
        </mesh>
        {hovered && block.card && (
          <Html position={[0, height + 0.15, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div className="w-max max-w-64 -translate-y-8 rounded-lg bg-black/80 px-3 py-2 text-left shadow-xl backdrop-blur-sm">
              <div className="text-sm font-semibold text-rice">{block.card.title}</div>
              <div className="mt-0.5 flex gap-2 text-[11px]">
                <span style={{ color: hue }}>{block.card.category}</span>
                {block.card.date && <span className="font-crt text-[13px] leading-none text-ash">{block.card.date.toLowerCase()}</span>}
              </div>
            </div>
          </Html>
        )}
      </group>
    </group>
  );
}

/** A warm lamp that follows the pointer over the roofs. */
function Lamp({ target }: { target: React.RefObject<Vector3> }) {
  const light = useRef<PointLight>(null);
  useFrame((_, dt) => {
    const l = light.current;
    if (!l) return;
    l.position.x = MathUtils.damp(l.position.x, target.current.x, 8, dt);
    l.position.z = MathUtils.damp(l.position.z, target.current.z, 8, dt);
  });
  return <pointLight ref={light} position={[0, 2.6, 0]} intensity={9} distance={7} decay={1.6} color="#ffd2a8" />;
}

/** Flies the camera's target and zoom to a point, then calls back. */
function useFlight() {
  const get = useThree((s) => s.get);
  const flight = useRef<{ from: Vector3; to: Vector3; z0: number; z1: number; t: number; done?: () => void } | null>(null);
  useFrame((state, dt) => {
    const f = flight.current;
    const controls = state.controls as MapControlsImpl | null;
    if (!f || !controls) return;
    const camera = state.camera as OrthographicCamera;
    f.t = Math.min(1, f.t + dt / 0.55);
    const e = 1 - (1 - f.t) ** 3;
    const target = f.from.clone().lerp(f.to, e);
    // Move the camera with its target, so the view angle holds.
    camera.position.add(target.clone().sub(controls.target));
    controls.target.copy(target);
    camera.zoom = MathUtils.lerp(f.z0, f.z1, e);
    camera.updateProjectionMatrix();
    controls.update();
    if (f.t === 1) {
      flight.current = null;
      f.done?.();
    }
  });
  return (to: Vector3, zoom: number, done?: () => void) => {
    const { controls, camera } = get();
    if (!controls) return done?.();
    flight.current = { from: (controls as MapControlsImpl).target.clone(), to, z0: camera.zoom, z1: zoom, t: 0, done };
  };
}

interface SceneProps {
  blocks: IsoBlock[];
  cols: number;
  rows: number;
  passes: (block: IsoBlock) => boolean;
  lines: { name: string; title: string; email: string };
  onOpen: (block: IsoBlock) => void;
  onSearch: () => void;
  /** Bumped to fly back to the whole city. */
  homeSignal: number;
}

function Scene({ blocks, cols, rows, passes, lines, onOpen, onSearch, homeSignal }: SceneProps) {
  const center = { x: cols / 2, z: rows / 2 };
  const [hovered, setHovered] = useState<string | null>(null);
  const lampTarget = useRef(new Vector3(0, 0, 0));
  const [fonts, setFonts] = useState<Fonts | null>(null);
  const size = useThree((s) => s.size);
  const get = useThree((s) => s.get);
  const fly = useFlight();

  // Canvas roofs wait for the web fonts, or they'd draw in the fallback.
  useEffect(() => {
    let alive = true;
    document.fonts.ready.then(() => alive && setFonts(readFonts()));
    return () => {
      alive = false;
    };
  }, []);

  // Fit the whole tray in view: its diagonal runs across the screen in an isometric view.
  const fitZoom = useMemo(() => Math.min(size.width / ((cols + rows) * 0.72), size.height / ((cols + rows) * 0.46)), [size, cols, rows]);
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current) return;
    fitted.current = true;
    const camera = get().camera;
    camera.zoom = fitZoom;
    camera.updateProjectionMatrix();
  }, [get, fitZoom]);
  useEffect(() => {
    if (homeSignal) fly(new Vector3(0, 0, 0), fitZoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeSignal]);

  useEffect(() => {
    document.body.style.cursor = hovered ? 'pointer' : '';
    return () => {
      document.body.style.cursor = '';
    };
  }, [hovered]);

  const reach = Math.hypot(center.x, center.z);

  return (
    <>
      <color attach="background" args={[LACQUER]} />
      <ambientLight intensity={0.7} />
      <hemisphereLight args={['#fff1e0', '#2a1c16', 0.9]} />
      <directionalLight
        position={[9, 14, -3]}
        intensity={2.2}
        color="#fff4e8"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-14}
        shadow-camera-right={14}
        shadow-camera-top={10}
        shadow-camera-bottom={-10}
        shadow-bias={-0.0006}
      />
      <Lamp target={lampTarget} />

      {/* The tray: walls showing between the blocks, and a lacquer rim around it. */}
      <mesh position={[0, -0.25, 0]} receiveShadow onPointerMove={(event) => lampTarget.current.copy(event.point)}>
        <boxGeometry args={[cols + 0.6, 0.5, rows + 0.6]} />
        <meshStandardMaterial color={WALL} roughness={0.8} />
      </mesh>
      <mesh position={[0, -0.6, 0]} receiveShadow>
        <boxGeometry args={[cols + 1.6, 1.0, rows + 1.6]} />
        <meshStandardMaterial color="#14100f" roughness={0.4} metalness={0.1} />
      </mesh>

      {blocks.map((block) => {
        const bx = block.col + block.w / 2 - center.x;
        const bz = block.row + block.h / 2 - center.z;
        return (
          <Block
            key={block.id}
            block={block}
            center={center}
            fonts={fonts}
            lines={lines}
            passes={passes(block)}
            riseDelay={(Math.hypot(bx, bz) / reach) * RISE_STAGGER_MS}
            hovered={hovered === block.id}
            onHover={setHovered}
            onLamp={(point) => lampTarget.current.copy(point)}
            onOpen={(b, top) => {
              if (b.kind === 'search') return onSearch();
              if (b.kind !== 'project') return;
              fly(top, fitZoom * 2.2, () => onOpen(b));
            }}
          />
        );
      })}

      <MapControls
        makeDefault
        enableDamping
        dampingFactor={0.12}
        screenSpacePanning={false}
        minZoom={fitZoom * 0.7}
        maxZoom={fitZoom * 4}
        minPolarAngle={0.45}
        maxPolarAngle={1.05}
      />
    </>
  );
}

export default function IsoCity(props: SceneProps) {
  return (
    <Canvas
      orthographic
      shadows
      dpr={[1, 2]}
      camera={{ position: [14, 14, 14], zoom: 40, near: -100, far: 200 }}
      onCreated={({ camera }) => camera.lookAt(0, 0, 0)}
    >
      <Scene {...props} />
    </Canvas>
  );
}
