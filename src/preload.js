const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = new Set([
  'app:info', 'app:openPath', 'app:openExternal', 'pick:folder',
  'settings:get', 'settings:set',
  'models:list', 'models:ps', 'models:unload', 'models:delete', 'models:ping', 'models:pull', 'models:pullCancel',
  'cast:list', 'cast:add', 'cast:look', 'cast:edit', 'cast:delete', 'cast:pic', 'music:state', 'music:make', 'music:again', 'music:stop', 'music:name', 'music:delete', 'music:sound', 'music:save', 'say:voices', 'say:speak', 'say:sound', 'say:write', 'moments:known', 'moments:find', 'shorts:state', 'shorts:save', 'shorts:new', 'shorts:pic', 'shorts:write', 'shorts:draw', 'shorts:listen', 'shorts:make', 'shorts:stop',
  'clips:ready', 'clips:pick', 'clips:pickMusic', 'clips:info', 'clips:strip', 'clips:last', 'auto:preview', 'clips:hear', 'clips:follow', 'clips:batch', 'clips:make', 'clips:stop', 'clips:state', 'gallery:list', 'gallery:thumb', 'gallery:fav', 'gallery:delete', 'gallery:open', 'gallery:again', 'doctor:check', 'doctor:fix',
  'queue:check', 'disk:state', 'disk:use', 'queue:retryFailed', 'audit:list', 'audit:stats', 'audit:clear', 'undo:restore', 'undo:restoreTurn', 'undo:restoreGroup', 'jobs:retry', 'jobs:check', 'jobtpl:list', 'jobtpl:save', 'jobtpl:delete', 'jobtpl:run', 'jobtpl:fromJob', 'safe:get', 'safe:set', 'safe:state', 'safe:schedule', 'jobs:history', 'jobs:timeline', 'jobs:stats', 'watch:list', 'watch:save', 'watch:delete', 'watch:toggle', 'watch:scan', 'watch:pickDir', 'review:get', 'review:decide', 'review:open', 'review:toQueue', 'guard:get', 'guard:set', 'setup:export', 'setup:pick', 'setup:preview', 'setup:import', 'rollback:state', 'rollback:find', 'rollback:download', 'rollback:run', 'rollback:unskip', 'diag:build', 'diag:save', 'quiet:get', 'quiet:set', 'jobs:output', 'pipe:list', 'pipe:save', 'pipe:delete', 'pipe:run', 'jobs:note', 'cleanup:selftest', 'cleanup:list', 'cleanup:save', 'cleanup:delete', 'cleanup:preview', 'cleanup:run', 'report:state', 'report:set', 'report:build', 'jobs:typical', 'jobtpl:check', 'settings:exportLite', 'settings:importLite', 'search:all', 'jobs:move', 'jobs:schedule', 'jobs:set', 'rules:list', 'rules:revoke', 'rules:revokeAll', 'stats:chats', 'audit:export', 'gpu:test', 'presets:list', 'presets:get', 'presets:save', 'presets:forget', 'presets:apply', 'undo:forChat', 'gpu:status', 'gpu:free', 'gpu:set', 'jobs:list', 'jobs:stop', 'jobs:clear', 'social:bestTimes', 'social:videoStats', 'backup:health', 'backup:files', 'backup:pick', 'backup:chats', 'backup:restoreChat', 'chats:list', 'chats:get', 'chats:create', 'chats:update', 'chats:delete', 'chats:deleted', 'chats:putBack', 'chats:erase', 'chats:export',
  'chat:send', 'chat:stop', 'chat:regenerate', 'chat:truncate', 'chat:running', 'tool:answer', 'goal:start', 'goal:pause', 'goal:resume', 'goal:stop', 'goal:set', 'goal:changes', 'goals:all', 'browse:list', 'browse:open', 'browse:show', 'browse:close', 'browse:forget', 'browse:sites', 'line:add', 'line:remove', 'line:move', 'line:now', 'line:hold', 'changes:list', 'changes:show', 'changes:keep', 'changes:back', 'goal:undo', 'program:list', 'program:output', 'program:stop', 'program:again', 'program:clear', 'goaltest:get', 'goaltest:start', 'goaltest:stop', 'goaltest:forget', 'goaltest:use', 'recipe:list', 'recipe:save', 'recipe:delete', 'recipe:match', 'recipe:keep', 'recipe:drop', 'helpers:list', 'helpers:save', 'helpers:delete', 'helpers:restore',
  'connectors:list', 'connectors:signin', 'connectors:cancelsignin', 'connectors:signout', 'connectors:save', 'connectors:delete', 'connectors:test', 'connectors:check', 'connectors:catalog', 'connectors:addFromCatalog', 'connectors:parse', 'connectors:addMany',
  'skills:list', 'skills:get', 'skills:save', 'skills:create', 'skills:delete', 'skills:toggle', 'skills:scan', 'skills:import',
  'memory:list', 'memory:add', 'memory:update', 'memory:remove', 'prompts:list', 'prompts:save', 'prompts:remove', 'chats:searchText', 'chats:branch', 'chat:star', 'code:save', 'compare:run', 'compare:stop', 'chats:fromCompare', 'stats:usage', 'skills:catalog', 'skills:installStarter', 'backup:export', 'backup:import', 'plugins:catalog', 'plugins:installFromCatalog', 'tor:test', 'comfy:status', 'comfy:start', 'comfy:stop', 'comfy:find', 'comfy:browse', 'image:get', 'image:save', 'image:generate', 'image:edit', 'image:import', 'chat:picfile', 'quick:ask', 'quick:open', 'quick:hide', 'quick:rebind', 'quick:keys', 'quick:pic', 'quick:who', 'quick:snip', 'snip:get', 'snip:ready', 'snip:take', 'snip:cancel', 'snip:chat', 'digest:list', 'digest:markSeen', 'digest:clear', 'digest:summarize', 'logs:get', 'logs:clear', 'logs:add', 'chats:pickProject', 'chats:setProject', 'chats:editMessage', 'chats:exportDoc', 'code:run', 'files:pick', 'files:read', 'plugins:list', 'plugins:install', 'plugins:remove', 'plugins:toggle',
  'library:list', 'library:create', 'library:rename', 'library:delete', 'library:pick', 'library:addPaths', 'library:removeSource', 'library:reindex', 'library:search', 'library:embedModels',
  'voice:transcribe', 'colibri:status', 'colibri:start', 'colibri:stop', 'colibri:use', 'social:status', 'social:save', 'social:signin', 'social:cancel', 'social:signout', 'social:rename', 'update:state', 'update:check', 'update:install',
  'pause:get', 'pause:set', 'backup:state', 'backup:now', 'backup:folder', 'backup:open', 'queue:list', 'queue:drafts', 'queue:dropDraft', 'queue:add', 'queue:remove', 'queue:run', 'queue:pickFile', 'queue:draft',
  'schedules:list', 'schedules:save', 'schedules:delete', 'schedules:toggle', 'schedules:run',
  'remote:status', 'remote:set', 'remote:pair', 'remote:revoke', 'remote:serve',
]);
const EVENTS = new Set(['goals:changed', 'browse:changed', 'program:changed', 'goaltest:event', 'cast:event', 'music:event', 'clips:event', 'shorts:event', 'safe:changed', 'gpu:changed', 'quick:event', 'compare:event', 'chat:event', 'chats:changed', 'tool:request', 'models:pull', 'schedules:changed', 'queue:changed', 'library:progress', 'update:state', 'navigate', 'tool:done', 'chat:external', 'remote:changed', 'models:changed']);

contextBridge.exposeInMainWorld('ls', {
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  call: (channel, arg) => {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('Blocked channel: ' + channel));
    return ipcRenderer.invoke(channel, arg);
  },
  on: (channel, cb) => {
    if (!EVENTS.has(channel)) throw new Error('Blocked event: ' + channel);
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
});
