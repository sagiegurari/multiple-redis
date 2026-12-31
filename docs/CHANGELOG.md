| Date        | Version | Description |
| ----------- | ------- | ----------- |
| 2026-12-31  | v5.0.0  | Require Node.js >=22, CI on Node LTS and latest, upgrade development dependencies |
| 2026-12-30  | v4.0.0  | Breaking: upgrade Redis to ^6.4.0 and update development dependencies. |
| 2026-12-30  | v3.0.0  | Breaking: require Node.js ^20.19.0, ^22.13.0, or >=24; update dependency ranges including Redis ^4.7.1 and event-emitter-enhancer ^2.0.0 or ^3.0.0. Add MULTI transactions per Redis instance (not atomic across instances), fixing #3. |
| 2020-05-12  | v2.0.0  | Migrate to github actions and upgrade minimal node version |
| 2020-02-10  | v1.3.0  | Upgrade to redis 3 |
| 2019-06-24  | v1.2.1  | Added 'forceParallel' option to issue GET in parallel #5 |
| 2017-07-26  | v1.0.61 | Added all-ready event and allConnected attribute |
| 2017-01-18  | v1.0.29 | setnx type commands now run in sequence and not in parallel |
| 2015-10-22  | v0.0.16 | Timeout child commands (see childCommandTimeout option) |
| 2015-09-23  | v0.0.7  | Upgrade to redis 2.0 |
| 2015-09-03  | v0.0.3  | Added support for connected and server_info attributes. |
| 2015-09-03  | v0.0.2  | Initial release. |
