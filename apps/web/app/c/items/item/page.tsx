import { ItemDetailView } from '../../../../features/items/components/item-detail-view';

// Inside the /c layout. The item ID is in the query (?item=…), like the company (D-042, D-079).
export default function ItemPage() {
  return <ItemDetailView />;
}
