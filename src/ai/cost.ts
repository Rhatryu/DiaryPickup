// Standard API prices per million tokens. See the dated model links in README.

export function textCost(model: string, input: number, cached: number, output: number) {
  const base = model?.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const rates =
    base === 'gpt-5.4-mini'
      ? ([0.75, 0.075, 4.5] as const)
      : base === 'gpt-4o-mini'
        ? ([0.15, 0.075, 0.6] as const)
        : undefined;
  if (
    !rates ||
    cached > input ||
    [input, cached, output].some((x) => !Number.isSafeInteger(x) || x < 0)
  )
    return;
  return ((input - cached) * rates[0] + cached * rates[1] + output * rates[2]) / 1_000_000;
}

let subtotal = 0;

export function formatCost(amount?: number) {
  if (amount === undefined || !Number.isFinite(amount) || amount < 0)
    return '無適用費率，略過金額估算';
  subtotal += amount;
  return '預估 US$' + amount.toFixed(8) + ' | 啟動後已估算合計 US$' + subtotal.toFixed(8);
}
