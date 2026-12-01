# Shared canvas proxy
One tailnet mapping for independent GSH project sessions.

## Specs
S1 «si tengo 2 intansias de gsha corriendo y genero 1 camva en cada una» — route each registered canvas by its own token without probing other apps.
S2 «al trabajar en varios proyectos a la vez» — share a proxy independent of the first session; release routes on disconnect and stop after the last session. Preserve Funnel checks and leave foreign port owners alone.
S3 «adelante apliquemos esta mejora y piensa despues si hay otro plomema como este que se pueda presentar» — integrate, verify the multi-session flow and report related risks.

## Tasks
T1 S1 worker: registered routes, HTTP forwarding, validation and tests; 0884733, 7/7 focused tests; independently verified.
T2 S2 worker: broker process and session leases with tests; 81f2bfb (597 lines including subprocess tests). Seven broker tests passed.
T3 S3 parent: controller integration, docs and three-session proof in 37eec90; Independent review found an overlapping-start rotation bug. Fixed and pinned in 80c5914: full suite 61/61; independent controller checks 17/17. Broker subprocess tests ran locally with mock Tailscale; independent broker review static only (scratch restriction). No live VPN test.

## Log
L1 adelante apliquemos esta mejora y piensa despues si hay otro plomema como este que se pueda presentar
L2 Prior lifecycle work isolated in 9552890 on feat/shared-canvas.
