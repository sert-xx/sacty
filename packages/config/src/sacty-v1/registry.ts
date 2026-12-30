import type { LayerItem } from '@sacty/contracts/task';

/** Something that a layer defines under a name, with what became of it. */
export interface Definition {
  name: string;
  item: Pick<LayerItem, 'source' | 'use' | 'by' | 'locked'>;
}

/**
 * The definitions in effect. Each layer first removes, then defines and finally
 * protects names. A protected name keeps its state for all later layers, even
 * if nothing has been defined under it.
 */
export class Registry<T extends Definition> {
  readonly #definitions = new Map<string, T>();
  readonly #owners = new Map<string, string>();

  /** Returns the layer that protects the name. Nothing has changed in that case. */
  remove(name: string, layer: string): string | undefined {
    const owner = this.#owners.get(name);
    const found = this.#definitions.get(name);
    if (owner !== undefined || found === undefined) return owner;
    found.item.use = 'removed';
    found.item.by = layer;
    this.#definitions.delete(name);
    return undefined;
  }

  /** Returns the layer that protects the name. The definition is not used in that case. */
  define(definition: T): string | undefined {
    const { name, item } = definition;
    const owner = this.#owners.get(name);
    if (owner !== undefined) {
      item.use = 'refused';
      item.by = owner;
      return owner;
    }
    const earlier = this.#definitions.get(name);
    if (earlier !== undefined) {
      earlier.item.use = 'replaced';
      earlier.item.by = item.source;
    }
    this.#definitions.set(name, definition);
    return undefined;
  }

  /** Returns whether this layer protects the name from now on. Otherwise, an earlier one already does. */
  protect(name: string, layer: string): boolean {
    if (this.#owners.has(name)) return false;
    this.#owners.set(name, layer);
    const found = this.#definitions.get(name);
    if (found !== undefined) {
      found.item.locked = true;
      found.item.by = layer;
    }
    return true;
  }

  has(name: string): boolean {
    return this.#definitions.has(name);
  }

  values(): T[] {
    return [...this.#definitions.values()];
  }
}
