import { PageHeader } from '../../../../components/ui/page-header';

// The item form arrives with slice 6b (D-079); the Add item button already points here.
export default function NewItemPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <PageHeader section="items" title="Add item" />
      <p className="text-fg-muted">The item form arrives in the next update.</p>
    </main>
  );
}
