/**
 * Edge pinning.
 *
 * The first user message states the task and the last one is the live
 * instruction. Neither may ever be archived, whatever the protocol calls them.
 * Archive fragments themselves are excluded: they are already folded.
 */

import { protectedItem } from './item.js'

/** Pin the first and last live user items so a fold never removes them. */
export function pinUserEdges(items) {
  const users = []
  items.forEach((item, index) => {
    if (item.role === 'user' && item.foldable && item.kind !== 'archive') users.push(index)
  })
  if (users.length === 0) return items
  const pinned = new Set(users.length === 1 ? users : [users[0], users[users.length - 1]])
  return items.map((item, index) => pinned.has(index)
    ? protectedItem(item.role, item.kind, item.chars, item.payload, 'user-edge', item.group)
    : item)
}
