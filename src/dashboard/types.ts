export interface Detail {
  title: string; big: string; note: string;
  breakdownLabel: string; breakdown: { name: string; value: number; of?: number }[];
  lists: { label: string; total: number; rows: { name: string; meta: string }[] }[];
}
export interface Tile { key: string; label: string; value: number; unit: string; icon: string; glass?: boolean; alert?: boolean; detail: Detail }
export interface HeroFigure { key: string; label: string; sub: string; delta: string; value: number }
export interface AttentionItem { title: string; why: string; tag: string }
export interface HistoryPoint { at: string; n: number }                       // at: 'Round 4, 14:20'
export interface HistorySeries { key: string; label: string; points: HistoryPoint[] }
export type Tone = 'plain' | 'gold' | 'red';
export interface PageRow { name: string; meta: string; tags: { text: string; tone: Tone }[] }
export interface PageSection { key: string; value: number; label: string; note: string; rows: PageRow[]; empty: string }  // one stat card + its list
export interface Page { key: string; label: string; icon: string; title: string; subtitle: string; search: string; sections: PageSection[] }
export interface DashboardData {
  product: 'Lantern'; tagline: string; greeting: string; level: string; name: string; dryRun: boolean; summary: string;
  hero: HeroFigure[]; gauge: { pct: number; label: string };
  tabs: { key: string; label: string; tiles: Tile[] }[];
  attention: AttentionItem[];
  history: { title: string; series: HistorySeries[]; empty: string };
  pages: Page[]; footer: { name: string; line: string };
}
