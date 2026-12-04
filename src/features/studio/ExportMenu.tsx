import { Download } from 'lucide-react';
import type { QueryState } from '../../stores/queryStore';
import type { ReportView } from '../../stores/reportStore';
import { MenuButton } from '../../ui/MenuButton';
import { downloadText } from '../export/download';
import { CSV_MIME, JSON_MIME, MARKDOWN_ROWS, resultFilename, resultToCsv, resultToJson, resultToMarkdownTable, resultToTsv, TSV_MIME } from '../export/resultExport';
import { MARKDOWN_MIME, REPORT_JSON_MIME, reportFilename, reportToJson, reportToMarkdown } from '../export/reportExport';
import { useSettings } from '../settings/context';
import { EXPORT_FORMATS, type ExportFormat } from '../../stores/settingsStore';
import type { MenuItem } from '../../ui/MenuButton';

/**
 * Export menu in the output bar (P-126): the loaded result rows as CSV, TSV or JSON (labelled when
 * the result was cut off; the default format from Settings → Exports is listed first, and the CSV
 * and TSV header row follows that setting), and the Verdict report as Markdown or JSON. Report
 * exports leave out SQL, names and key values unless the "with SQL and names" item is chosen.
 * Files are written only on these explicit actions and never leave the device otherwise.
 */
export function ExportMenu({ query, report, announce }: { query: QueryState; report: ReportView; announce(m: string): void }) {
  const { exportFormat, exportHeader } = useSettings();
  const run = query.status === 'done' ? query.run : null;
  const result = run?.result ?? null;
  const rep = report.report;
  const opts = { current: report.current, ...(report.historicalReason ? { historicalReason: report.historicalReason } : {}) };
  const partial = result ? Object.values(result.truncation).some(Boolean) : false;
  const rowsLabel = result ? ` (${result.rows.length.toLocaleString('en-US')} ${partial ? 'loaded ' : ''}rows)` : '';
  const done = (format: string) => announce(`Downloaded the ${partial ? 'loaded rows of the ' : ''}result as ${format}.`);
  const resultItems: Record<ExportFormat, MenuItem> = {
    csv: { label: result ? `Result as CSV${rowsLabel}` : 'Result as CSV (no result)', disabled: !result, run: () => {
      if (!result) return;
      downloadText(resultFilename(result, 'csv'), resultToCsv(result, { header: exportHeader }), CSV_MIME);
      done('CSV');
    } },
    tsv: { label: result ? `Result as TSV${rowsLabel}` : 'Result as TSV (no result)', disabled: !result, run: () => {
      if (!result) return;
      downloadText(resultFilename(result, 'tsv'), resultToTsv(result, { header: exportHeader }), TSV_MIME);
      done('TSV');
    } },
    json: { label: result ? 'Result as JSON' : 'Result as JSON (no result)', disabled: !result, run: () => {
      if (!result || !run) return;
      downloadText(resultFilename(result, 'json'), resultToJson(result, { ordered: run.ordered }), JSON_MIME);
      done('JSON');
    } },
  };
  // Copies go to the clipboard only on this explicit choice (nothing leaves the device).
  const copy = (text: string, what: string) => {
    const failed = () => announce(`Not copied: the browser did not allow writing to the clipboard.`);
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(text).then(() => announce(what), failed);
  };
  const loaded = result ? `${result.rows.length.toLocaleString('en-US')} ${partial ? 'loaded ' : ''}rows` : '';
  const copyItems: MenuItem[] = [
    { label: 'Copy result as TSV (paste into a spreadsheet)', disabled: !result, run: () => result && copy(resultToTsv(result, { header: exportHeader }), `Copied ${loaded} as TSV.`) },
    { label: 'Copy result as Markdown table', disabled: !result, run: () => result && copy(resultToMarkdownTable(result), `Copied ${result.rows.length > MARKDOWN_ROWS ? `the first ${MARKDOWN_ROWS} of ${loaded}` : loaded} as a Markdown table.`) },
  ];
  // The default format first, then the others in their usual order (CSV, TSV, JSON).
  const order = [exportFormat, ...EXPORT_FORMATS.filter((f) => f !== exportFormat)];
  return (
    <MenuButton
      label="Export"
      className="btn btn-small st-export"
      align="end"
      items={[
        ...order.map((f) => resultItems[f]),
        ...copyItems,
        { label: rep ? 'Verdict report (Markdown)' : 'Verdict report (not analyzed)', disabled: !rep, run: () => {
          if (!rep) return;
          downloadText(reportFilename(rep, 'md'), reportToMarkdown(rep, opts), MARKDOWN_MIME);
          announce('Downloaded the Verdict report as Markdown, without SQL, names or key values.');
        } },
        { label: 'Verdict report (JSON)', disabled: !rep, run: () => {
          if (!rep) return;
          downloadText(reportFilename(rep, 'json'), reportToJson(rep, opts), REPORT_JSON_MIME);
          announce('Downloaded the Verdict report as JSON, without SQL, names or key values.');
        } },
        { label: 'Verdict report with SQL and names (Markdown)', disabled: !rep, run: () => {
          if (!rep) return;
          downloadText(reportFilename(rep, 'md'), reportToMarkdown(rep, { ...opts, includeSql: true, includeIdentifiers: true, includeWitnesses: true }), MARKDOWN_MIME);
          announce('Downloaded the Verdict report as Markdown, including the SQL, names and key values.');
        } },
      ]}
    >
      <Download size={14} aria-hidden="true" />
      Export
    </MenuButton>
  );
}
