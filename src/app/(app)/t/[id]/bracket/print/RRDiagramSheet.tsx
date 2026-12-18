import { rrLayout } from '@/components/rr-diagram-model';
import { PrintPage } from '@/ds';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { truncateTeamName } from '@/lib/print/team-name';
import { rangeText } from '@/lib/print/page-range';
import type { CrossTable } from '../model';
import styles from './RRDiagramSheet.module.css';
import type { PrintSheetProps } from './types';

const characters = new Intl.Segmenter('zh-TW', { granularity: 'grapheme' });
const diagramWidth = 341;
const graphSpan = 188;
const verticalMargin = 68;
const nameLineHeight = 17;

function nameLines(name: string): string[] {
  const graphemes = Array.from(characters.segment(truncateTeamName(name)), part => part.segment);
  const lines: string[] = [];
  for (let index = 0; index < graphemes.length; index += 4) {
    lines.push(graphemes.slice(index, index + 4).join(''));
  }
  return lines;
}

function GroupDiagram({ table }: { table: CrossTable }) {
  const { label, entrants } = table;
  const { vertices } = rrLayout(entrants.length);
  const xs = vertices.map(([x]) => x);
  const ys = vertices.map(([, y]) => y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = graphSpan / Math.max(1, maxX - minX, maxY - minY);
  const centerX = diagramWidth / 2;
  const height = 2 * verticalMargin + (maxY - minY) * scale;
  const points = vertices.map(([x, y]) => ({
    x: centerX + (x - (maxX + minX) / 2) * scale,
    y: verticalMargin + (y - minY) * scale,
  }));

  return (
    <section data-print-diagram-group="">
      <div className={styles.heading}>
        <h3>{label} 組</h3>
        <span>{entrants.length} 隊</span>
      </div>
      <svg className={styles.diagram} viewBox={`0 0 ${diagramWidth} ${height}`} width={diagramWidth} height={height}
        role="img" aria-label={`${label} 組`}>
        {points.flatMap((from, index) => points.slice(index + 1).map((to, offset) =>
          <line key={`${index}-${offset}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />,
        ))}
        {points.map(({ x, y }, index) => {
          const team = entrants[index];
          const lines = nameLines(team.name);
          const side = x < centerX - 10 ? -1 : x > centerX + 10 ? 1 : 0;
          const nameX = x + side * 16;
          const nameY = y < height / 2 ? y - 16 - (lines.length - 1) * nameLineHeight : y + 29;
          return (
            <g key={team.id}>
              <circle cx={x} cy={y} r={12} />
              <text x={x} y={y} dominantBaseline="central" textAnchor="middle" className={styles.number}>{index + 1}</text>
              <text textAnchor={side < 0 ? 'end' : side > 0 ? 'start' : 'middle'} className={styles.name}>
                {lines.map((line, row) => <tspan key={row} x={nameX} y={nameY + row * nameLineHeight}>{line}</tspan>)}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

export function RRDiagramSheet({ section, tournamentName, divisionName }: PrintSheetProps<'round_robin'>) {
  const { tables } = section;
  const pages = Array.from({ length: Math.ceil(tables.length / 4) }, (_, i) => tables.slice(i * 4, i * 4 + 4));
  const counts = new Map<number, string[]>();
  for (const table of tables) {
    const size = table.entrants.length;
    counts.set(size, [...(counts.get(size) ?? []), table.label]);
  }
  const detail = [...counts].map(([size, labels]) => {
    const range = labels.length > 2 && labels.every((label, i) => label.charCodeAt(0) === labels[0].charCodeAt(0) + i)
      ? `${labels[0]}–${labels.at(-1)}` : labels.join('、');
    return `${range} 組${labels.length > 1 ? '各 ' : ' '}${size} 隊`;
  }).join(' · ');

  return <PrintDocument>
    {pages.map((groups, index) => <PrintPage key={index} eventName={tournamentName}
      documentName={`循環賽分組圖 · ${divisionName}`} detail={detail}
      range={`${rangeText(groups[0].label, groups[groups.length - 1].label)} 組`} data-print-rr-diagram="">
      <div className={styles.groups}>{groups.map(table => <GroupDiagram key={table.groupNo} table={table} />)}</div>
    </PrintPage>)}
  </PrintDocument>;
}
