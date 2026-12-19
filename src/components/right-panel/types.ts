import { getCurrencySymbol, formatFiatAmount } from '@/lib/format';

export interface RightPanelProps {
  isConnected: boolean;
  isConnecting: boolean;
  amount: string;
  quote: { destinationAmount: string; rate: number; currency: string } | null;
  isLoadingQuote: boolean;
  currency: string;
  onConnect: () => void;
}

export { getCurrencySymbol };

export function formatRate(rate: number, currency: string): string {
  if (!rate) return '—';
  return `${formatFiatAmount(rate, currency)} / USDC`;
}

export function formatNetworkFee(quote: RightPanelProps['quote']): string {
  if (!quote) return '—';
  return '2.50 USDC';
}
