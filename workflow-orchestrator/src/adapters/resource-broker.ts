/**
 * Bounded Resource Concurrency Slot Broker.
 */

import type {SlotLoadSnapshot} from '../shared/types.ts';

export class ResourceSlotBroker {
  private readonly maxWorkerSlots: number;
  private activeWorkerSlots = 0;
  private readonly workerWaitQueue: Array<() => void> = [];
  private humanPriorityBusy = false;
  private readonly humanWaitQueue: Array<() => void> = [];

  constructor(maxWorkerSlots = 3) {
    this.maxWorkerSlots = Math.max(1, Math.floor(maxWorkerSlots));
  }

  async acquireWorkerSlot(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.activeWorkerSlots < this.maxWorkerSlots) {
      this.activeWorkerSlots += 1;
      return this.createWorkerRelease();
    }
    await this.waitForSlot(this.workerWaitQueue, signal);
    return this.createWorkerRelease();
  }

  async acquireHumanPrioritySlot(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (!this.humanPriorityBusy) {
      this.humanPriorityBusy = true;
      return this.createHumanRelease();
    }
    await this.waitForSlot(this.humanWaitQueue, signal);
    return this.createHumanRelease();
  }

  private waitForSlot(queue: Array<() => void>, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const ready = () => {signal?.removeEventListener('abort', abort); resolve();};
      const abort = () => {
        const index = queue.indexOf(ready);
        if (index >= 0) queue.splice(index, 1);
        signal?.removeEventListener('abort', abort);
        reject(signal?.reason ?? new Error('槽位等待已中止'));
      };
      queue.push(ready);
      signal?.addEventListener('abort', abort, {once: true});
      if (signal?.aborted) abort();
    });
  }

  getSnapshot(): SlotLoadSnapshot {
    return {
      maxWorkerSlots: this.maxWorkerSlots,
      activeWorkerSlots: this.activeWorkerSlots,
      queuedWorkerTasks: this.workerWaitQueue.length,
      humanPrioritySlotBusy: this.humanPriorityBusy,
    };
  }

  private createWorkerRelease(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.workerWaitQueue.shift();
      if (next) {
        next();
      } else {
        this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
      }
    };
  }

  private createHumanRelease(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.humanWaitQueue.shift();
      if (next) {
        next();
      } else {
        this.humanPriorityBusy = false;
      }
    };
  }
}
