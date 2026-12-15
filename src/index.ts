import type { Activate, Capabilities, SourceDefinition } from '../sdk/coda'
import { auth } from './account'
import { catalog, search } from './catalog'
import { Client } from './client'
import { discussion } from './comments'
import { discovery } from './discovery'
import { library } from './library'
import { lyrics } from './lyrics'
import { playback } from './playback'

function music(client: Client): Capabilities {
  const { chart, capabilities } = discovery(client)
  const { library: folders, mutations, playlistDetail, playlistCover } = library(client, chart)
  return {
    'search@1': search(client),
    'playback.audio@1': playback(client),
    'lyrics@1': lyrics(client),
    'library@1': folders,
    'mutations@1': mutations,
    'coda.comments@1': discussion(client),
    ...catalog(client, playlistDetail, playlistCover), ...capabilities
  }
}

export const activate: Activate = coda => {
  let client = new Client(coda)
  const account = auth(coda, () => client, session => {
    client.dispose()
    client = new Client(coda, session)
    source.capabilities = { 'auth@1': account.capability, ...music(client) }
  })
  const source: SourceDefinition = {
    id: 'bilibili', capabilities: { 'auth@1': account.capability, ...music(client) }
  }
  coda.sources.register(source)
  return () => { account.close(); client.dispose() }
}
