import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Lab', robots: { index: false } };

const EXPERIMENTS = [
  { href: '/', name: 'Depth board', note: 'The board as a lit tray: a lamp under the pointer, a slight tilt, slabs that lift on hover.' },
  { href: '/?flat', name: 'Flat board', note: 'The same board without depth, to compare.' },
  { href: '/lab/lid', name: 'Lid', note: 'The depth board opening under a bento lid that lifts off while the slabs drop in.' },
  { href: '/lab/iso', name: 'Iso city', note: 'The layout as an isometric city of blocks. Filters raise the matches; click a block to fly in and open it.' },
];

/** 3D experiments on the board, side by side. */
export default function Lab() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-4 py-16">
      <h1 className="wordmark text-5xl">lab</h1>
      <div className="tray grid-cols-1">
        {EXPERIMENTS.map((x) => (
          <Link key={x.href} href={x.href} className="cell block p-5 no-underline transition-colors hover:bg-cell-raised">
            <div className="font-semibold text-rice">{x.name}</div>
            <div className="mt-1 text-sm text-ash">{x.note}</div>
            <div className="mt-2 font-crt text-lg leading-none text-orange">{x.href}</div>
          </Link>
        ))}
      </div>
    </main>
  );
}
