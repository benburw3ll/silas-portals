// `@widgetbutler/sdk/client`: core's API for UIs, with no React in it.
export { CoreClient, CoreError, type CoreClientOptions, type EventInfo } from './client.ts'
export {
  EVENTS_PROTOCOL,
  EventSocket,
  topicMatches,
  type ConnectionStatus,
  type EventMessage,
  type RetryOptions,
  type WebSocketFactory,
  type WebSocketLike,
} from './socket.ts'
