import type { Metadata } from 'next';
import { boardProjects, getLayout, infoContent, introProfile, viewfinderProjects } from '@/lib/board';
import { IsoLab } from './IsoLab';

export const metadata: Metadata = { title: 'Lab: iso city', robots: { index: false } };

/** The board as an isometric city of blocks. */
export default function IsoPage() {
  const layout = getLayout();
  return (
    <IsoLab
      layout={layout}
      projects={boardProjects(layout)}
      profile={introProfile()}
      email={infoContent().links.email}
      details={viewfinderProjects()}
    />
  );
}
