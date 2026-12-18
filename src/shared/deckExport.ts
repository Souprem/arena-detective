/** Arena's deck import format: "Deck", "N Name" lines, then a blank line and "Sideboard". */
export function arenaExport(d: { main: Array<{ name: string; qty: number }>; side: Array<{ name: string; qty: number }> }): string {
  const lines = (cs: Array<{ name: string; qty: number }>) => cs.map((c) => `${c.qty} ${c.name}`);
  return ['Deck', ...lines(d.main), ...(d.side.length ? ['', 'Sideboard', ...lines(d.side)] : [])].join('\n');
}
