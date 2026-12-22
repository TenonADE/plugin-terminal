import type { PluginRpcId, PluginRpcMessage } from "@tenonade/protocol/plugin-rpc";
import type { ToPage } from "./messages.ts";

const pending = new Map<PluginRpcId, PromiseWithResolvers<void>>();
let nextId = 0;

export function send(message: PluginRpcMessage) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function call(id: number, message: PluginRpcMessage) {
  const deferred = Promise.withResolvers<void>();
  pending.set(id, deferred);
  send(message);
  return deferred.promise;
}

/** 网页准备好接收时完成，面板已关闭时失败。 */
export function push(streamId: string, message: ToPage) {
  const id = ++nextId;
  return call(id, { jsonrpc: "2.0", id, method: "host.panelMessage", params: { streamId, payload: { ...message } } });
}

export function closePanel(streamId: string, reason: string) {
  const id = ++nextId;
  return call(id, { jsonrpc: "2.0", id, method: "host.closePanel", params: { streamId, reason } });
}

export function receive(reply: Exclude<PluginRpcMessage, { method: string }>) {
  if (reply.id === null) return;
  const waiter = pending.get(reply.id);
  pending.delete(reply.id);
  if ("error" in reply) waiter?.reject(new Error(reply.error.message));
  else waiter?.resolve();
}
