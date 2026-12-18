const teamNameSegmenter = new Intl.Segmenter('zh-TW', { granularity: 'grapheme' });
const maxTeamNameLength = 10;

export function truncateTeamName(name: string): string {
  const characters = Array.from(teamNameSegmenter.segment(name), ({ segment }) => segment);
  return characters.length > maxTeamNameLength
    ? `${characters.slice(0, maxTeamNameLength).join('')}…`
    : name;
}
