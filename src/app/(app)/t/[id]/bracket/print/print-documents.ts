export const ROUND_ROBIN_BLANK_DIAGRAM_ENABLED: boolean = true;

export const roundRobinPrintDocuments = {
  crossTable: '交叉表',
  blankDiagram: '空白分組圖',
} as const;

export type RoundRobinPrintDocument = keyof typeof roundRobinPrintDocuments;
export const roundRobinPrintKinds: readonly RoundRobinPrintDocument[] = ['crossTable', 'blankDiagram'];
