'use client';

import type {
  CSSProperties,
  PointerEventHandler,
  ReactNode,
  WheelEventHandler,
} from 'react';
import { motion } from 'framer-motion';
import type { CardPosition, ThemeConfig } from '../BentoGrid.types';
import { useBoardDepthMode } from './depth';

/** Depth mode: the slab's thickness is drawn as layers at these fractions of it, under the face. */
const SLAB_LAYERS = [0, 0.2, 0.4, 0.6, 0.8, 0.95];

interface BaseCardProps {
  id: string;
  position: CardPosition;
  theme: ThemeConfig;
  isFocused?: boolean;
  entranceIndex?: number;
  className?: string;
  shellClassName?: string;
  shellStyle?: CSSProperties;
  positionMode?: 'absolute' | 'fixed';
  hoverEnabled?: boolean;
  motionMode?: 'spring' | 'instant';
  ariaLabel?: string;
  href?: string;
  children: ReactNode;
  onClick?: () => void;
  onHoverStart?: () => void;
  onHoverEnd?: () => void;
  onPointerDown?: PointerEventHandler<HTMLDivElement>;
  onWheel?: WheelEventHandler<HTMLDivElement>;
}

export function BaseCard({
  id,
  position,
  theme,
  isFocused = false,
  className,
  shellClassName,
  shellStyle,
  positionMode = 'absolute',
  hoverEnabled = true,
  ariaLabel,
  href,
  children,
  onClick,
  onHoverStart,
  onHoverEnd,
  onPointerDown,
  onWheel,
}: BaseCardProps) {
  const isInteractive = Boolean(onClick) || Boolean(href);
  const depth = useBoardDepthMode();
  const shell = (
    <div
      data-bento-cell
      className={[
        'h-full w-full overflow-hidden transition-all duration-300 ease-out',
        shellClassName,
      ].filter(Boolean).join(' ')}
      style={{
        background: theme.card.background,
        border: isFocused ? `1px solid ${theme.accent.primary}66` : theme.card.border,
        borderRadius: theme.card.borderRadius,
        boxShadow: isFocused
          ? `0 0 0 3px ${theme.accent.primary}, ${theme.card.hoverShadow}`
          : theme.card.shadow,
        ...shellStyle,
      }}
    >
      {children}
    </div>
  );

  const face = href ? (
    <a
      href={href}
      aria-label={ariaLabel}
      className="block h-full w-full no-underline text-inherit"
    >
      {shell}
    </a>
  ) : (
    shell
  );

  return (
    <motion.div
      key={id}
      className={[
        positionMode,
        isInteractive ? 'cursor-pointer' : 'cursor-default',
        'select-none',
        depth && 'depth-card',
        depth && hoverEnabled && 'depth-liftable',
        className,
      ].filter(Boolean).join(' ')}
      style={{
        width: position.width,
        height: position.height,
        // Depth mode shades each slab from where the lamp is relative to its centre (canvas units).
        ...(depth &&
          ({
            '--cx': position.x + position.width / 2,
            '--cy': position.y + position.height / 2,
            '--hw': position.width / 2,
            '--hh': position.height / 2,
          } as CSSProperties)),
      }}
      // Mount in place, fully drawn: cards mount as the board pans, and a
      // fade-in there reads as the board loading.
      initial={{ opacity: 1, x: position.x, y: position.y, rotate: position.rotation }}
      animate={{
        opacity: 1,
        x: position.x,
        y: position.y,
        rotate: position.rotation,
      }}
      // Exit must complete on the same frame so AnimatePresence cannot reuse
      // the existing DOM node if the card's id is respawned by the queue
      // before exit finishes — that reuse would interpolate the node from its
      // old position to the new one via spring, "flying" across the viewport.
      exit={{ opacity: 0, transition: { duration: 0 } }}
      transition={{
        type: 'spring',
        stiffness: 300,
        damping: 30,
        opacity: { duration: 0.35, ease: 'easeOut' },
      }}
      // Compartments sit in the tray's walls, so they don't grow on hover; the
      // image inside does. A press still gives.
      whileTap={hoverEnabled ? { scale: 0.985 } : undefined}
      onHoverStart={onHoverStart}
      onHoverEnd={onHoverEnd}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onWheel={onWheel}
      aria-label={ariaLabel}
    >
      {depth ? (
        <>
          {/* The shadow the slab casts away from the lamp: on the floor, and across the neighbours once it lifts. */}
          <div aria-hidden className="depth-cast depth-cast-floor" style={{ borderRadius: theme.card.borderRadius }} />
          <div aria-hidden className="depth-cast depth-cast-high" style={{ borderRadius: theme.card.borderRadius }} />
          <div className="depth-body">
            {SLAB_LAYERS.map((z) => (
              <div
                key={z}
                aria-hidden
                className="depth-layer"
                style={{ borderRadius: theme.card.borderRadius, '--z': z } as CSSProperties}
              />
            ))}
            <div className="depth-slab">
              {face}
              {/* The lamp on the face: the rim's shade and lit edge, the falloff and the sheen. */}
              <div aria-hidden className="depth-light" style={{ borderRadius: theme.card.borderRadius }} />
            </div>
          </div>
        </>
      ) : (
        face
      )}
    </motion.div>
  );
}
