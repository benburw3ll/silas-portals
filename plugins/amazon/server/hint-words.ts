// Amazon's generic words, given as terms rather than keywords (#1388). Amazon is a weak portal: its
// actions read an outside service (`outside: true`), so core takes its terms as hints, not names
// (ADR-0063 decision 2). "shopping" alone still brings Amazon in with the chat's recent portals;
// beside a portal the message names ("add oat milk to the shopping list" names To-do) it loads
// nothing, and Amazon stays in reach through tool search. Its own keywords (order, cart, basket,
// buy) still name it.
export const HINT_WORDS: readonly string[] = ['shopping', 'shop']
