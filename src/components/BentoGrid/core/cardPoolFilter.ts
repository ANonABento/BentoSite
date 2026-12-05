import type { CardData } from '../BentoGrid.types';
import { isPinnedCard } from '../BentoGrid.constants';

/**
 * Tool chips on the search card. Labels are the words a recruiter types;
 * each one matches the technology strings projects actually use.
 */
export const toolFilters: { label: string; test: (technology: string) => boolean }[] = [
  { label: 'ROS 2', test: (t) => /^ros\s*2$/i.test(t) },
  { label: 'PyTorch', test: (t) => /^pytorch$/i.test(t) },
  { label: 'OpenCV', test: (t) => /opencv/i.test(t) },
  { label: 'Python', test: (t) => /^python$/i.test(t) },
  { label: 'C / C++', test: (t) => /^(c|c\+\+)$/i.test(t) },
  { label: 'TypeScript', test: (t) => /^typescript$/i.test(t) },
];

const toolByLabel = new Map(toolFilters.map((tool) => [tool.label, tool]));

export function filterCards(
  cards: CardData[],
  searchTerm: string,
  category: string | null,
): CardData[] {
  const normalizedSearch = searchTerm.trim().toLowerCase();
  const tool = category ? toolByLabel.get(category) : undefined;

  return cards.filter((card) => {
    // Pinned cards (intro, contact) are part of the board, not the result set.
    if (isPinnedCard(card)) return true;
    if (tool) {
      if (card.type !== 'project' || !(card.technologies ?? []).some(tool.test)) return false;
    } else if (category && card.category !== category) return false;
    if (!normalizedSearch) return true;

    const searchable = [
      card.title,
      card.description,
      card.category,
      ...(card.type === 'project' ? card.technologies ?? [] : []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return searchable.includes(normalizedSearch);
  });
}

/** How many projects (not intro, info or tech tiles) a card list holds. */
export function countContentCards(cards: readonly CardData[]): number {
  return cards.filter((card) => card.type !== 'intro' && card.type !== 'info').length;
}
