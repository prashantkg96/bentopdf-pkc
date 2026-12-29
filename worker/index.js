import {
  TIMESTAMP_RELAY_PATH,
  handleTimestampRelay,
} from './timestamp-relay.js';

/**
 * The PDF Tools Worker. Cloudflare serves every file in dist/ before this code
 * is reached, so it only ever sees paths that are not a file: the timestamp
 * relay, and addresses that do not exist.
 */
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === TIMESTAMP_RELAY_PATH) {
      return handleTimestampRelay(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
