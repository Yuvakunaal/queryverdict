import { Download } from 'lucide-react';
import type { QueryState } from '../../stores/queryStore';
import type { ReportView } from '../../stores/reportStore';
import { MenuButton } from '../../ui/MenuButton';
import { downloadText } from '../export/download';
import { CSV_MIME, JSON_MIME, resultFilename, resultToCsv, resultToJson } from '../export/resultExport';
import { MARKDOWN_MIME, REPORT_JSON_MIME, reportFilename, reportToJson, reportToMarkdown } from '../export/reportExport';

/**
 * Export menu in the output bar (P-126): the loaded result rows as CSV or JSON (labelled when the
 * result was cut off), and the Verdict report as Markdown or JSON. Report exports leave out SQL,
 * names and key values unless the "with SQL and names" item is chosen. Files are written only on
 * these explicit actions and never leave the device otherwise.
 */
export function ExportMenu({ query, report, announce }: { query: QueryState; report: ReportView; announce(m: string): void }) {
  const run = query.status === 'done' ? query.run : null;
  const result = run?.result ?? null;
  const rep = report.report;
  const opts = { current: report.current, ...(report.historicalReason ? { historicalReason: report.historicalReason } : {}) };
  const partial = result ? Object.values(result.truncation).some(Boolean) : false;
  return (
    <MenuButton
      label="Export"
      className="btn btn-small st-export"
      align="end"
      items={[
        { label: result ? `Result as CSV (${result.rows.length.toLocaleString('en-US')} ${partial ? 'loaded ' : ''}rows)` : 'Result as CSV (no result)', disabled: !result, run: () => {
          if (!result) return;
          downloadText(resultFilename(result, 'csv'), resultToCsv(result), CSV_MIME);
          announce(`Downloaded the ${partial ? 'loaded rows of the ' : ''}result as CSV.`);
        } },
        { label: result ? 'Result as JSON' : 'Result as JSON (no result)', disabled: !result, run: () => {
          if (!result || !run) return;
          downloadText(resultFilename(result, 'json'), resultToJson(result, { ordered: run.ordered }), JSON_MIME);
          announce(`Downloaded the ${partial ? 'loaded rows of the ' : ''}result as JSON.`);
        } },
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
