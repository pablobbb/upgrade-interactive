// node:events for the browser bundle. Ink routes keypresses through an
// EventEmitter, so this one has to really work, unlike most shims here.
export class EventEmitter {
  constructor() {
    /** @type {Map<string | symbol, Function[]>} */
    this._events = new Map();
  }
  on(name, fn) {
    const list = this._events.get(name);
    if (list) list.push(fn);
    else this._events.set(name, [fn]);
    return this;
  }
  addListener(name, fn) {
    return this.on(name, fn);
  }
  prependListener(name, fn) {
    this.on(name, fn);
    const list = this._events.get(name);
    list.unshift(list.pop());
    return this;
  }
  once(name, fn) {
    const wrapper = (...args) => {
      this.off(name, wrapper);
      fn.apply(this, args);
    };
    wrapper.listener = fn;
    return this.on(name, wrapper);
  }
  off(name, fn) {
    const list = this._events.get(name);
    if (!list) return this;
    const i = list.findIndex((f) => f === fn || f.listener === fn);
    if (i !== -1) list.splice(i, 1);
    return this;
  }
  removeListener(name, fn) {
    return this.off(name, fn);
  }
  removeAllListeners(name) {
    if (name === undefined) this._events.clear();
    else this._events.delete(name);
    return this;
  }
  emit(name, ...args) {
    const list = this._events.get(name);
    if (!list || list.length === 0) return false;
    for (const fn of [...list]) fn.apply(this, args);
    return true;
  }
  listeners(name) {
    return (this._events.get(name) || []).map((f) => f.listener || f);
  }
  listenerCount(name) {
    return (this._events.get(name) || []).length;
  }
  setMaxListeners() {
    return this;
  }
  getMaxListeners() {
    return Infinity;
  }
}
export default EventEmitter;
