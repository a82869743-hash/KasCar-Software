// Tax breakdown for a customer in another state: one IGST column instead of CGST + SGST.
interface Props {
  groups: { [rate: number]: { taxable: number; tax: number } };
  border?: string;
  width?: string;
}

const money = (n: number) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function IgstTaxTable({ groups, border = '#cbd5e1', width = '46%' }: Props) {
  const cell = { border: `1px solid ${border}`, padding: '4px 6px' };
  const rates = Object.keys(groups).map(Number);
  const taxable = rates.reduce((s, r) => s + groups[r].taxable, 0);
  const tax = rates.reduce((s, r) => s + groups[r].tax, 0);
  return (
    <div style={{ marginTop: 16, pageBreakInside: 'avoid', marginBottom: 16 }}>
      <table className="tax-table" style={{ width, marginLeft: 'auto', borderCollapse: 'collapse', border: `1px solid ${border}`, fontSize: 10 }}>
        <thead>
          <tr style={{ background: '#f8fafc' }}>
            <th rowSpan={2} style={{ ...cell, textAlign: 'left' }}>Taxable Value</th>
            <th colSpan={2} style={{ ...cell, textAlign: 'center' }}>IGST</th>
          </tr>
          <tr style={{ background: '#f8fafc' }}>
            <th style={{ ...cell, textAlign: 'center' }}>%</th>
            <th style={{ ...cell, textAlign: 'right' }}>Amt</th>
          </tr>
        </thead>
        <tbody>
          {rates.map((r) => (
            <tr key={r}>
              <td style={{ ...cell, fontFamily: 'monospace' }}>{money(groups[r].taxable)}</td>
              <td style={{ ...cell, textAlign: 'center' }}>{r}%</td>
              <td style={{ ...cell, textAlign: 'right', fontFamily: 'monospace' }}>{money(groups[r].tax)}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 'bold', background: '#f1f5f9' }}>
            <td style={{ ...cell, fontFamily: 'monospace' }}>{money(taxable)}</td>
            <td style={cell}></td>
            <td style={{ ...cell, textAlign: 'right', fontFamily: 'monospace' }}>{money(tax)}</td>
          </tr>
        </tbody>
      </table>
      <div style={{ textAlign: 'right', fontSize: 9, marginTop: 2 }}>Customer is outside the garage's state: IGST charged.</div>
    </div>
  );
}
