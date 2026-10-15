import type { Metadata } from 'next';
import { HomeGrid } from '../../_components/HomeGrid';
import { boardProjects, getLayout, infoContent, introProfile, viewfinderProjects } from '@/lib/board';

export const metadata: Metadata = { title: 'Lab: lid', robots: { index: false } };

/** The board, opening under a bento lid instead of the tray fill. */
export default function LidLab() {
  const layout = getLayout();
  return (
    <HomeGrid
      layout={layout}
      projects={boardProjects(layout)}
      profile={introProfile()}
      info={infoContent()}
      details={viewfinderProjects()}
      intro="lid"
    />
  );
}
