'use strict';

// Only confirmed choices made in this editor belong to its history.
// An independent edit in another client is a new base.
class Decisions {
  constructor() { this.clear(); }
  clear() {
    this.undo = [];
    this.redo = [];
  }
  record(before, after, origin) {
    const changes = [];
    for (let i = 0; i < before.length; i++) {
      if (before[i] !== after[i]) changes.push([i, before[i], after[i]]);
    }
    if (!changes.length) return;
    if (origin === 'edit') {
      this.redo.length = 0;
      this.undo.push(changes);
      if (this.undo.length > 100) this.undo.shift();
      return;
    }
    if (origin === 'undo' || origin === 'redo') {
      const step = this[origin].at(-1);
      const undo = origin === 'undo';
      if (step?.length === changes.length && step.every(([i, a, b]) =>
          before[i] === (undo ? b : a) && after[i] === (undo ? a : b))) {
        this[undo ? 'redo' : 'undo'].push(this[origin].pop());
        return;
      }
    }
    this.clear();
  }
  // Prepare a new selection without touching the stacks until it is accepted.
  prepare(current, direction) {
    const step = this[direction].at(-1);
    if (!step) return;
    const undo = direction === 'undo';
    const values = current.slice();
    for (const [i, a, b] of step) {
      if (current[i] !== (undo ? b : a)) return;
      values[i] = undo ? a : b;
    }
    return {values, index:step[0][0]};
  }
}

module.exports = {Decisions};
