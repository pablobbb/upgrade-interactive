// node:stream for the browser bundle. Ink only checks `instanceof Stream` on
// what it is given, and patch-console (off in the demo) imports PassThrough.
import { EventEmitter } from './events.js';
export class Stream extends EventEmitter {}
export class PassThrough extends Stream {}
export default Stream;
