import type { Metadata } from 'next';
import { MeasureProbe } from './MeasureProbe';

export const metadata: Metadata = { title: '競賽規程' };

export default function PrintMeasureProbe() {
  return <MeasureProbe />;
}
