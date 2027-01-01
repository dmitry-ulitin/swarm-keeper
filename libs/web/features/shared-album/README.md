# @swarm-keeper/feature-shared-album

The `shared-album` feature: the page of an album opened by a link, for friends without an account. It sits outside the signed-in shell and never asks who is looking. Layers: `data-access` (store and API calls), `feature` (pages), `ui` (components without store dependencies). Features never import each other.
