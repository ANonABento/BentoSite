'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { BoardLayout, CardData, IntroProfile, ProjectCardData } from '@/components/BentoGrid';
import { filterCards } from '@/components/BentoGrid/core';
import { Viewfinder } from '@/components/Viewfinder/Viewfinder';
import type { ViewfinderProject } from '@/components/Viewfinder/types';
import { categoryHue, type IsoBlock } from './IsoCity';

// three.js only loads in the browser.
const IsoCity = dynamic(() => import('./IsoCity'), { ssr: false });

interface IsoLabProps {
  layout: BoardLayout;
  projects: ProjectCardData[];
  profile: IntroProfile;
  email: string;
  details: Record<string, ViewfinderProject>;
}

export function IsoLab({ layout, projects, profile, email, details }: IsoLabProps) {
  const blocks = useMemo<IsoBlock[]>(() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    return layout.cards.flatMap((placed): IsoBlock[] => {
      const base = { id: placed.id, col: placed.col, row: placed.row, w: placed.w, h: placed.h };
      if (placed.id === 'intro' || placed.id === 'contact' || placed.id === 'search') return [{ ...base, kind: placed.id }];
      const card = byId.get(placed.id);
      return card ? [{ ...base, kind: 'project', card }] : [];
    });
  }, [layout, projects]);

  const categories = useMemo(() => [...new Set(projects.map((p) => p.category).filter((c): c is string => Boolean(c)))].sort(), [projects]);
  const [term, setTerm] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const matches = useMemo(() => new Set(filterCards(projects as CardData[], term, category).map((c) => c.id)), [projects, term, category]);
  const passes = useCallback((block: IsoBlock) => block.kind !== 'project' || matches.has(block.id), [matches]);

  const [open, setOpen] = useState<string | null>(null);
  const [home, setHome] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const lines = useMemo(() => ({ name: profile.name, title: profile.title, email }), [profile, email]);

  return (
    <main className="fixed inset-0 overflow-hidden bg-lacquer">
      <IsoCity
        blocks={blocks}
        cols={layout.cols}
        rows={layout.rows}
        passes={passes}
        lines={lines}
        onOpen={(block) => setOpen(block.id)}
        onSearch={() => inputRef.current?.focus()}
        homeSignal={home}
      />

      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="pointer-events-auto flex max-w-xl flex-col gap-2 rounded-xl bg-orange p-3 text-lacquer shadow-[0_10px_30px_rgb(0_0_0/0.45)]">
          <label className="flex items-center gap-2 rounded-lg bg-black/15 px-3 py-1.5">
            <span className="font-crt text-xl leading-none">&gt;</span>
            <input
              ref={inputRef}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="search projects"
              aria-label="Search projects"
              className="min-w-0 flex-1 bg-transparent font-crt text-xl leading-none outline-none placeholder:text-current placeholder:opacity-55"
            />
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setCategory(null)}
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${category === null ? 'bg-lacquer text-orange' : 'bg-black/10'}`}
            >
              All ({matches.size}/{projects.length})
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategory(cat === category ? null : cat)}
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${category === cat ? 'bg-lacquer text-orange' : 'bg-black/10'}`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: categoryHue(cat) }} />
                {cat}
              </button>
            ))}
          </div>
        </div>
        <div className="pointer-events-auto flex items-center gap-3 rounded-xl bg-black/60 px-3 py-2 text-xs text-ash backdrop-blur-sm">
          <span>drag to pan · scroll to zoom · right-drag to turn</span>
          <button onClick={() => setHome((n) => n + 1)} className="text-rice hover:text-orange">
            Recenter
          </button>
          <Link href="/" className="text-rice hover:text-orange">
            Flat board
          </Link>
        </div>
      </div>

      <AnimatePresence>
        {open && details[open] && <Viewfinder key={open} project={details[open]} origin={null} onClose={() => setOpen(null)} />}
      </AnimatePresence>
    </main>
  );
}
