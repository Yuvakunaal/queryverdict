import { MoreHorizontal } from 'lucide-react';
import { downloadText } from '../export/download';
import { MenuButton } from '../../ui/MenuButton';

export interface EditorMenuProps {
  readonly sql: string;
  readonly name: string;
  readonly disabled: boolean;
  onRunAll(): void;
  onRename(): void;
  announce(message: string): void;
}

/**
 * The toolbar's More menu (P-126): Run all statements, Copy query, Download .sql, Rename
 * worksheet. Copying and downloading happen only on these explicit actions.
 */
export function EditorMenu({ sql, name, disabled, onRunAll, onRename, announce }: EditorMenuProps) {
  return (
    <MenuButton
      label="More query actions"
      items={[
        { label: 'Run all statements', disabled: disabled || sql.trim() === '', run: onRunAll },
        {
          label: 'Copy query',
          disabled: sql === '',
          run: () => {
            navigator.clipboard.writeText(sql).then(
              () => announce(`Copied ${name}.sql to the clipboard.`),
              () => announce('Could not copy to the clipboard.'),
            );
          },
        },
        {
          label: 'Download .sql',
          disabled: sql === '',
          run: () => {
            downloadText(`${name}.sql`, sql, 'application/sql');
            announce(`Downloaded ${name}.sql.`);
          },
        },
        { label: 'Rename worksheet', run: onRename },
      ]}
    >
      <MoreHorizontal size={16} aria-hidden="true" />
    </MenuButton>
  );
}
