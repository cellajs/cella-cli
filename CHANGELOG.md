# Changelog

## [0.27.1](https://github.com/cellajs/cella-cli/compare/cli-0.27.0...cli-0.27.1) (2026-12-30)


### 🐞 Bug fixes

* **infra:** the DNS and certificate gates wait between polls instead of failing the apply ([#266](https://github.com/cellajs/cella-cli/issues/266)) ([5de06e8](https://github.com/cellajs/cella-cli/commit/5de06e882f1a518ccc70573eaee26c9fec85087b))

## [0.27.0](https://github.com/cellajs/cella-cli/compare/cli-0.26.0...cli-0.27.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **style:** a top-level function with a body is a declaration, a private function stands below its first caller, and --fix rewrites both ([#264](https://github.com/cellajs/cella-cli/issues/264))

### 🎉 New features

* **style:** a top-level function with a body is a declaration, a private function stands below its first caller, and --fix rewrites both ([#264](https://github.com/cellajs/cella-cli/issues/264)) ([8996032](https://github.com/cellajs/cella-cli/commit/899603252030442fb6d45371c881c99bc96a150a))

## [0.26.0](https://github.com/cellajs/cella-cli/compare/cli-0.25.3...cli-0.26.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* an upgrade merges without git's rename detection, a file that leaves a protected path takes upstream's copy, the upgrade commit stamps no template review line, and a word rename skips a file where it would join two names ([#261](https://github.com/cellajs/cella-cli/issues/261))

### 🎉 New features

* **infra:** rotate-data-keys replaces a key that encrypts stored data in three steps, and the description takes the database's connection limit and the load balancer's type ([#263](https://github.com/cellajs/cella-cli/issues/263)) ([51e3689](https://github.com/cellajs/cella-cli/commit/51e3689763bf5bd300c2cb26eedd8727aaa49ffb))


### 🐞 Bug fixes

* an upgrade merges without git's rename detection, a file that leaves a protected path takes upstream's copy, the upgrade commit stamps no template review line, and a word rename skips a file where it would join two names ([#261](https://github.com/cellajs/cella-cli/issues/261)) ([945066d](https://github.com/cellajs/cella-cli/commit/945066d56fe867783d717994e1ef62f5321506f1))

## [0.25.3](https://github.com/cellajs/cella-cli/compare/cli-0.25.2...cli-0.25.3) (2026-12-25)


### 🐞 Bug fixes

* upgrade leads match a removed locale key in key form, a file the app left out stays out of the report, the upgrade PR lists conflicts and drifted files, stale upgrade branches are deleted, and the trunk fast-forward survives fetch.prune ([#259](https://github.com/cellajs/cella-cli/issues/259)) ([525fdb8](https://github.com/cellajs/cella-cli/commit/525fdb829fa0d43c72655b0a4e226887464ff0e4))

## [0.25.2](https://github.com/cellajs/cella-cli/compare/cli-0.25.1...cli-0.25.2) (2026-12-24)


### 🎉 New features

* **infra:** an app's engines.node may be a range, and the deploy runs the newest Node the CLI pins within it ([#257](https://github.com/cellajs/cella-cli/issues/257)) ([414c050](https://github.com/cellajs/cella-cli/commit/414c050c2debf559e862d15e9a7d9bfc26142a6f))

## [0.25.1](https://github.com/cellajs/cella-cli/compare/cli-0.25.0...cli-0.25.1) (2026-12-24)


### 🐞 Bug fixes

* **upgrade:** the rename step lists the names a rename joined and the app's table files it changed ([#255](https://github.com/cellajs/cella-cli/issues/255)) ([b530bce](https://github.com/cellajs/cella-cli/commit/b530bce5a1f1ea474f6c9475d61d237b1b069cba))

## [0.25.0](https://github.com/cellajs/cella-cli/compare/cli-0.24.0...cli-0.25.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **style:** the replaced-word rule also finds mint, counted signal, spread window and lost case, and the CLI's own lines say create or issue ([#253](https://github.com/cellajs/cella-cli/issues/253))

### 🎉 New features

* **style:** the replaced-word rule also finds mint, counted signal, spread window and lost case, and the CLI's own lines say create or issue ([#253](https://github.com/cellajs/cella-cli/issues/253)) ([08fb9b5](https://github.com/cellajs/cella-cli/commit/08fb9b5e67f41e8d2260a3719d23ba5bc228b55e))

## [0.24.0](https://github.com/cellajs/cella-cli/compare/cli-0.23.2...cli-0.24.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* the CLI's own names, output and docs say reject and response, and the replaced-word rule is back in the style run ([#251](https://github.com/cellajs/cella-cli/issues/251))

### 🎉 New features

* the CLI's own names, output and docs say reject and response, and the replaced-word rule is back in the style run ([#251](https://github.com/cellajs/cella-cli/issues/251)) ([b4aaa70](https://github.com/cellajs/cella-cli/commit/b4aaa70aea2bc7b4209584227214e551ec8a54d0))


### 🐞 Bug fixes

* **upgrade:** a rename table can no longer write under .git, rename a package name, drop a duplicate key or merge against a killed run's graft ([#250](https://github.com/cellajs/cella-cli/issues/250)) ([8e4dc4b](https://github.com/cellajs/cella-cli/commit/8e4dc4b6a6972de6c6b0beb52e9214ea2c7468b7))

## [0.23.2](https://github.com/cellajs/cella-cli/compare/cli-0.23.1...cli-0.23.2) (2026-12-23)


### 🐞 Bug fixes

* **style:** the replaced-word rule stays out of the run until the template's rename sweep pins it ([#248](https://github.com/cellajs/cella-cli/issues/248)) ([1a53f73](https://github.com/cellajs/cella-cli/commit/1a53f7396326c4b539dec4f85063be52ffa3c53b))

## [0.23.1](https://github.com/cellajs/cella-cli/compare/cli-0.23.0...cli-0.23.1) (2026-12-23)


### 🎉 New features

* **style:** the FAQ key passes the replaced-word rule, and the guidelines and the audit ledger are skipped ([#246](https://github.com/cellajs/cella-cli/issues/246)) ([3f36d4a](https://github.com/cellajs/cella-cli/commit/3f36d4a201090fc6dc2244a8acde1890df61213c))

## [0.23.0](https://github.com/cellajs/cella-cli/compare/cli-0.22.0...cli-0.23.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **style:** a replaced word is a finding in any file, path or locale key ([#243](https://github.com/cellajs/cella-cli/issues/243))
* **infra:** a short link is /+code, apart from an organization's /@slug ([#242](https://github.com/cellajs/cella-cli/issues/242))

### 🎉 New features

* **infra:** a short link is /+code, apart from an organization's /[@slug](https://github.com/slug) ([#242](https://github.com/cellajs/cella-cli/issues/242)) ([135bdc1](https://github.com/cellajs/cella-cli/commit/135bdc1c19cbe586482c1220f23aa4ccef985e4a))
* **style:** a replaced word is a finding in any file, path or locale key ([#243](https://github.com/cellajs/cella-cli/issues/243)) ([1be2a3d](https://github.com/cellajs/cella-cli/commit/1be2a3d9a139b1013d09297ebcff4fe187a272e0))
* **upgrade:** an alignment's rename table renames words on both sides before the merge, and align rename applies one to the working tree ([#245](https://github.com/cellajs/cella-cli/issues/245)) ([e4e50c1](https://github.com/cellajs/cella-cli/commit/e4e50c106fb5a2912c254c3ff2fbd71d8ec7ae32))

## [0.22.0](https://github.com/cellajs/cella-cli/compare/cli-0.21.1...cli-0.22.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* **infra:** a runtime secret names its images, the applied description is what the files say, and one testbed mode ([#238](https://github.com/cellajs/cella-cli/issues/238))

### 🎉 New features

* **infra:** a runtime secret names its images, the applied description is what the files say, and one testbed mode ([#238](https://github.com/cellajs/cella-cli/issues/238)) ([43bc08f](https://github.com/cellajs/cella-cli/commit/43bc08f6d656cacc5c4e1bdcc563276533c6aa17))


### 🐞 Bug fixes

* **ci:** the publish job reads its tarball as a file path ([#240](https://github.com/cellajs/cella-cli/issues/240)) ([dd67546](https://github.com/cellajs/cella-cli/commit/dd6754610005caf7573f3068a52621e41ebc986d))
* **security:** a release tag deploys only a commit that states its version ([#239](https://github.com/cellajs/cella-cli/issues/239)) ([6863bcc](https://github.com/cellajs/cella-cli/commit/6863bccdd0762d00c4ffe9ecbc24a59ac21cdd31))

## [0.21.1](https://github.com/cellajs/cella-cli/compare/cli-0.21.0...cli-0.21.1) (2026-12-21)


### 🔧 Small improvements

* a command loads only its own code, the compiler API comes from TypeScript 6 directly, and the menus ship inside the bundle ([#235](https://github.com/cellajs/cella-cli/issues/235)) ([ec04585](https://github.com/cellajs/cella-cli/commit/ec04585b0bb1add6e694434e2dc90cfbf96a164e))

## [0.21.0](https://github.com/cellajs/cella-cli/compare/cli-0.20.1...cli-0.21.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **infra:** a short link of 14 characters reaches the API, and the share link matcher goes ([#232](https://github.com/cellajs/cella-cli/issues/232))

### 🎉 New features

* **infra:** a short link of 14 characters reaches the API, and the share link matcher goes ([#232](https://github.com/cellajs/cella-cli/issues/232)) ([3a89340](https://github.com/cellajs/cella-cli/commit/3a893403e8e08c3f5258c1e777db94148a70a41b))

## [0.20.1](https://github.com/cellajs/cella-cli/compare/cli-0.20.0...cli-0.20.1) (2026-12-18)


### 🎉 New features

* **infra:** a short link of 10 characters reaches the API ([#229](https://github.com/cellajs/cella-cli/issues/229)) ([26624f2](https://github.com/cellajs/cella-cli/commit/26624f24c4d6f3e3452539923e7278243cd7a137))


### 🐞 Bug fixes

* **upgrade:** a branch without a committed upgrade is not shipped, an entry both sides changed is reported, and a merged file keeps the app's review line ([#231](https://github.com/cellajs/cella-cli/issues/231)) ([6fbdb53](https://github.com/cellajs/cella-cli/commit/6fbdb534b451693c3966e2ab01aeba5d7844532e))

## [0.20.0](https://github.com/cellajs/cella-cli/compare/cli-0.19.1...cli-0.20.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* the review count shows files changed since their review, the frontend asks for a phone's model, and the bench drops its stack sampler ([#228](https://github.com/cellajs/cella-cli/issues/228))

### 🎉 New features

* a page editor for an app's Markdown and MDX pages on its Vite dev server ([#225](https://github.com/cellajs/cella-cli/issues/225)) ([56ae6dc](https://github.com/cellajs/cella-cli/commit/56ae6dca8e09424e8f50ef8834f0dcebbfc5f5c3))
* the review count shows files changed since their review, the frontend asks for a phone's model, and the bench drops its stack sampler ([#228](https://github.com/cellajs/cella-cli/issues/228)) ([2afd62f](https://github.com/cellajs/cella-cli/commit/2afd62f439f8e220ac164050a7b52482861f27bb))

## [0.19.1](https://github.com/cellajs/cella-cli/compare/cli-0.19.0...cli-0.19.1) (2026-12-17)


### 🎉 New features

* **infra:** a deploy builds a chunk import map, and its checks read every start-up script ([#223](https://github.com/cellajs/cella-cli/issues/223)) ([0f30eb8](https://github.com/cellajs/cella-cli/commit/0f30eb85e7c45cd97de1475a2ccf38b50c61bafd))

## [0.19.0](https://github.com/cellajs/cella-cli/compare/cli-0.18.0...cli-0.19.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **infra:** boot diagnostics, IAM applications and the "iam" command name what they are ([#221](https://github.com/cellajs/cella-cli/issues/221))

### 🔧 Small improvements

* **infra:** boot diagnostics, IAM applications and the "iam" command name what they are ([#221](https://github.com/cellajs/cella-cli/issues/221)) ([750f59f](https://github.com/cellajs/cella-cli/commit/750f59f46a3fce4b506ada4f310fccb2f301be38))

## [0.18.0](https://github.com/cellajs/cella-cli/compare/cli-0.17.2...cli-0.18.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* **infra:** a service folds into the singleVM host by default, and the description takes no coHosted ([#219](https://github.com/cellajs/cella-cli/issues/219))

### 🎉 New features

* **upgrade:** an upgrade takes the security fixes that fit the app's version ranges ([#218](https://github.com/cellajs/cella-cli/issues/218)) ([9c6685a](https://github.com/cellajs/cella-cli/commit/9c6685aca33144b2709fbfd848ce0c17ead165a8))


### 🔧 Small improvements

* **infra:** a service folds into the singleVM host by default, and the description takes no coHosted ([#219](https://github.com/cellajs/cella-cli/issues/219)) ([f801214](https://github.com/cellajs/cella-cli/commit/f801214ac36e8690c10ee3db93f094857dbccf28))

## [0.17.2](https://github.com/cellajs/cella-cli/compare/cli-0.17.1...cli-0.17.2) (2026-12-15)


### 🐞 Bug fixes

* **audit:** an update that leaves a patched version is held back ([#216](https://github.com/cellajs/cella-cli/issues/216)) ([67e92ae](https://github.com/cellajs/cella-cli/commit/67e92ae2616da05c50424e1c6d0f1e60b76ed0cc))

## [0.17.1](https://github.com/cellajs/cella-cli/compare/cli-0.17.0...cli-0.17.1) (2026-12-15)


### 🎉 New features

* **shoot:** a shot can show one part of the window ([#214](https://github.com/cellajs/cella-cli/issues/214)) ([218989f](https://github.com/cellajs/cella-cli/commit/218989f3618875a3ee4c33ccc0c2a5c024b9ea5f))
* **style:** seven cast patterns are reported on changed lines ([#212](https://github.com/cellajs/cella-cli/issues/212)) ([49ec532](https://github.com/cellajs/cella-cli/commit/49ec5321d85b28187ad489cb596be6b8e21af63a))


### 🐞 Bug fixes

* **infra:** a 500 on the private NIC's security group is sent again ([#213](https://github.com/cellajs/cella-cli/issues/213)) ([c6b0be3](https://github.com/cellajs/cella-cli/commit/c6b0be32d52e750a967c692a31d2371bccffe399))

## [0.17.0](https://github.com/cellajs/cella-cli/compare/cli-0.16.4...cli-0.17.0) (2026-12-14)


### ⚠ BREAKING CHANGES

* the deploy run calls its steps directly, one database replaces the store registry, and tests that mirror the code go ([#211](https://github.com/cellajs/cella-cli/issues/211))
* **review:** a review line keeps its status in one place, and names its reviewers after it ([#210](https://github.com/cellajs/cella-cli/issues/210))

### 🎉 New features

* **review:** a review line keeps its status in one place, and names its reviewers after it ([#210](https://github.com/cellajs/cella-cli/issues/210)) ([1ae6109](https://github.com/cellajs/cella-cli/commit/1ae610998ce50c759b148a55f9c57a6498aa71ec))
* **stats:** stats counts any repository, and groups by folder where there are no packages ([#207](https://github.com/cellajs/cella-cli/issues/207)) ([5ba3f66](https://github.com/cellajs/cella-cli/commit/5ba3f6651204c467c262f0b7965d7bec32b043b7))


### 🔧 Small improvements

* the deploy run calls its steps directly, one database replaces the store registry, and tests that mirror the code go ([#211](https://github.com/cellajs/cella-cli/issues/211)) ([cd7ae93](https://github.com/cellajs/cella-cli/commit/cd7ae932c808dd76482c26f500048bf06db253f4))

## [0.16.4](https://github.com/cellajs/cella-cli/compare/cli-0.16.3...cli-0.16.4) (2026-12-13)


### 🎉 New features

* **bench:** a run compares with the median of five, warns on a busy machine and can lead with its peak rate ([#205](https://github.com/cellajs/cella-cli/issues/205)) ([235b489](https://github.com/cellajs/cella-cli/commit/235b489beda881d2bc6e8256fe44534dfe15c529))

## [0.16.3](https://github.com/cellajs/cella-cli/compare/cli-0.16.2...cli-0.16.3) (2026-12-13)


### 🐞 Bug fixes

* **infra:** a machine's private NIC carries its role's security group ([#202](https://github.com/cellajs/cella-cli/issues/202)) ([b6a70ac](https://github.com/cellajs/cella-cli/commit/b6a70ac31b65d8869d40d380a72076b42b6b181d))
* **review:** the commit hook keeps a review stamp that came with the file ([#204](https://github.com/cellajs/cella-cli/issues/204)) ([2ae43d1](https://github.com/cellajs/cella-cli/commit/2ae43d1925101d6792c82902e8e4f33f895d9463))

## [0.16.2](https://github.com/cellajs/cella-cli/compare/cli-0.16.1...cli-0.16.2) (2026-12-11)


### 🐞 Bug fixes

* **infra:** an apply starts a blocked release again only when it fits what was applied ([#199](https://github.com/cellajs/cella-cli/issues/199)) ([3b88ca9](https://github.com/cellajs/cella-cli/commit/3b88ca9b966ef6ff87e04bfa51ec3cac5e943d33))
* **infra:** the apex redirects every path, its worker script included ([#201](https://github.com/cellajs/cella-cli/issues/201)) ([1c98637](https://github.com/cellajs/cella-cli/commit/1c9863794f18ab9bae6c7d01cf3731fa4859611d))

## [0.16.1](https://github.com/cellajs/cella-cli/compare/cli-0.16.0...cli-0.16.1) (2026-12-11)


### 🐞 Bug fixes

* **infra:** a missing value names the action that makes it, and status takes --json ([#197](https://github.com/cellajs/cella-cli/issues/197)) ([dd37a36](https://github.com/cellajs/cella-cli/commit/dd37a36f90bdb8615e7a9ccbb4eb74d4aa3bd658))

## [0.16.0](https://github.com/cellajs/cella-cli/compare/cli-0.15.9...cli-0.16.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **infra:** a routed service's path comes from appConfig, and the description takes no pathPrefix ([#195](https://github.com/cellajs/cella-cli/issues/195))

### 🎉 New features

* **infra:** a routed service's path comes from appConfig, and the description takes no pathPrefix ([#195](https://github.com/cellajs/cella-cli/issues/195)) ([804ff96](https://github.com/cellajs/cella-cli/commit/804ff96925e71e4c8e60ea4978fb32a660723579))

## [0.15.9](https://github.com/cellajs/cella-cli/compare/cli-0.15.8...cli-0.15.9) (2026-12-11)


### 🎉 New features

* **infra:** a share link typed in capitals reaches the API ([#193](https://github.com/cellajs/cella-cli/issues/193)) ([5b6d8ec](https://github.com/cellajs/cella-cli/commit/5b6d8ecd583b87c19b6c57913986c7603cb582db))

## [0.15.8](https://github.com/cellajs/cella-cli/compare/cli-0.15.7...cli-0.15.8) (2026-12-11)


### 🐞 Bug fixes

* **review:** an agent's commit stamps the review a person set, and a Dockerfile and .env.example take a review line ([#191](https://github.com/cellajs/cella-cli/issues/191)) ([3b0c641](https://github.com/cellajs/cella-cli/commit/3b0c641b0e53551653ea4b5d03e239c4f3f5416a))

## [0.15.7](https://github.com/cellajs/cella-cli/compare/cli-0.15.6...cli-0.15.7) (2026-12-11)


### 🎉 New features

* **pentest:** zizmor audits the GitHub Actions workflows, and the workflows pin the latest actions ([#189](https://github.com/cellajs/cella-cli/issues/189)) ([20260b1](https://github.com/cellajs/cella-cli/commit/20260b114f9c9a027d71dfadbbca8f2f31730840))

## [0.15.6](https://github.com/cellajs/cella-cli/compare/cli-0.15.5...cli-0.15.6) (2026-12-11)


### 🎉 New features

* **review:** a review line in every file, stamped by the commit hook and counted by stats ([#186](https://github.com/cellajs/cella-cli/issues/186)) ([7a3b18e](https://github.com/cellajs/cella-cli/commit/7a3b18ed684336b051e7bc2566d42919bc201d99))
* **review:** runReviewCheck for pnpm check, which adds lines and stamps no review ([#188](https://github.com/cellajs/cella-cli/issues/188)) ([440029f](https://github.com/cellajs/cella-cli/commit/440029ff7334736924c8fd9cb022615cdb31cf5a))

## [0.15.5](https://github.com/cellajs/cella-cli/compare/cli-0.15.4...cli-0.15.5) (2026-12-10)


### 🎉 New features

* **infra:** an app declares buckets and database logins ([#185](https://github.com/cellajs/cella-cli/issues/185)) ([fbf79b8](https://github.com/cellajs/cella-cli/commit/fbf79b8a4d25399b155e5b0d5505736cf5a43471))
* **infra:** env shows a value that is no secret as it is typed, and names the way back ([#183](https://github.com/cellajs/cella-cli/issues/183)) ([3bd0a66](https://github.com/cellajs/cella-cli/commit/3bd0a667528a4ada418d9e0877a37d1a623c7b65))


### 🐞 Bug fixes

* **infra:** the install asks for what a deploy needs, and a refused repository read says why ([#184](https://github.com/cellajs/cella-cli/issues/184)) ([7d1b550](https://github.com/cellajs/cella-cli/commit/7d1b55057b3c3086708d91e0d5854fb09b7480fd))
* **infra:** the install names the stack file to commit and runs no git command ([#181](https://github.com/cellajs/cella-cli/issues/181)) ([f6098cd](https://github.com/cellajs/cella-cli/commit/f6098cd00815ba10170aa574929fa74aa06d75d4))

## [0.15.4](https://github.com/cellajs/cella-cli/compare/cli-0.15.3...cli-0.15.4) (2026-12-10)


### 🐞 Bug fixes

* **infra:** an install loads Pulumi's automation API under plain Node ([#179](https://github.com/cellajs/cella-cli/issues/179)) ([56af620](https://github.com/cellajs/cella-cli/commit/56af620d627aaf359ac05f2b2157e866966d8565))

## [0.15.3](https://github.com/cellajs/cella-cli/compare/cli-0.15.2...cli-0.15.3) (2026-12-10)


### 🐞 Bug fixes

* **infra:** the engine pins the Node 26.15.0 images ([#177](https://github.com/cellajs/cella-cli/issues/177)) ([36fdd2f](https://github.com/cellajs/cella-cli/commit/36fdd2f136f082c0ab69fc0d842069eeb852cd43))

## [0.15.2](https://github.com/cellajs/cella-cli/compare/cli-0.15.1...cli-0.15.2) (2026-12-10)


### 🎉 New features

* **bench:** an app's bench seeds and stack sampler run from the CLI ([#176](https://github.com/cellajs/cella-cli/issues/176)) ([b588e22](https://github.com/cellajs/cella-cli/commit/b588e221fbfad4f502d46eb33213a336471cfad4))
* **stats:** an app column shows the share of lines the template lacked at the last upgrade ([#173](https://github.com/cellajs/cella-cli/issues/173)) ([adcc5f1](https://github.com/cellajs/cella-cli/commit/adcc5f16a0b74c886b49f4d3f78eab9c4ba89ed7))
* **style:** raw-color and import-extension rules, and bench measures a testbed without development checks ([#175](https://github.com/cellajs/cella-cli/issues/175)) ([c3ee076](https://github.com/cellajs/cella-cli/commit/c3ee076ec20b4d6e7cd06cae262654ddecc05df5))

## [0.15.1](https://github.com/cellajs/cella-cli/compare/cli-0.15.0...cli-0.15.1) (2026-12-09)


### 🎉 New features

* **infra:** an apply closes an open database endpoint in its own run, after one question ([#171](https://github.com/cellajs/cella-cli/issues/171)) ([626216f](https://github.com/cellajs/cella-cli/commit/626216fd0ea70a5bf773c805ad5f9e7f24cc433b))

## [0.15.0](https://github.com/cellajs/cella-cli/compare/cli-0.14.5...cli-0.15.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* **infra:** apply makes the three database logins at the provider's levels, with a connection string for the relay ([#169](https://github.com/cellajs/cella-cli/issues/169))

### 🎉 New features

* **infra:** apply makes the three database logins at the provider's levels, with a connection string for the relay ([#169](https://github.com/cellajs/cella-cli/issues/169)) ([5d7458b](https://github.com/cellajs/cella-cli/commit/5d7458b389767b8ceabb9926619616acac58715c))

## [0.14.5](https://github.com/cellajs/cella-cli/compare/cli-0.14.4...cli-0.14.5) (2026-12-09)


### 🐞 Bug fixes

* **infra:** a first install makes the boot-diag bucket before it takes the stack lease that lives there ([#167](https://github.com/cellajs/cella-cli/issues/167)) ([34f4fad](https://github.com/cellajs/cella-cli/commit/34f4fadbe92af33135f3f232067b6455d4908de0))

## [0.14.4](https://github.com/cellajs/cella-cli/compare/cli-0.14.3...cli-0.14.4) (2026-12-09)


### 🐞 Bug fixes

* **infra:** a session takes an operator key with ten minutes left, and the howto asks for a one-hour key ([#163](https://github.com/cellajs/cella-cli/issues/163)) ([3210b9c](https://github.com/cellajs/cella-cli/commit/3210b9c85ade9d90191a77b1c032f5a154a072f7))
* **infra:** the DNS zone check refreshes a zone Scaleway leaves pending after its domain was validated ([#166](https://github.com/cellajs/cella-cli/issues/166)) ([2bd4754](https://github.com/cellajs/cella-cli/commit/2bd4754a345741f41dae2b9ab81b5d777ef13bd0))
* **infra:** the install's first-release row and deploy prompt name the repository's newest release ([#164](https://github.com/cellajs/cella-cli/issues/164)) ([ef25c19](https://github.com/cellajs/cella-cli/commit/ef25c196548efb7ba63179049e2ec65b97e5b586))

## [0.14.3](https://github.com/cellajs/cella-cli/compare/cli-0.14.2...cli-0.14.3) (2026-12-09)


### 🎉 New features

* read apiUrl, maintainer and enabledAuthMethods beside their former names ([#162](https://github.com/cellajs/cella-cli/issues/162)) ([a39b5c4](https://github.com/cellajs/cella-cli/commit/a39b5c4cc67affed5942ac633fcb5370607e5ff5))


### 🐞 Bug fixes

* **infra:** db-open makes the database endpoint over the RDB API, so it opens again after a db-close ([#158](https://github.com/cellajs/cella-cli/issues/158)) ([f8e5adc](https://github.com/cellajs/cella-cli/commit/f8e5adca2b65b7a04bb32f7a0a7a06be3afa040e))
* **infra:** the printed database connection string verifies the instance CA without the host name ([#161](https://github.com/cellajs/cella-cli/issues/161)) ([3d70ec7](https://github.com/cellajs/cella-cli/commit/3d70ec7349a2345718844d94fad43c1d0bba1db3))
* **style:** product-cache-write reads the mark keepers in query/lists ([#160](https://github.com/cellajs/cella-cli/issues/160)) ([b3f32d6](https://github.com/cellajs/cella-cli/commit/b3f32d641197b23d1590a210a8e3a061cea4bab9))
* **testbed:** the testbed starts the Yjs relay by its folder, whatever its package is named ([#157](https://github.com/cellajs/cella-cli/issues/157)) ([4d182c7](https://github.com/cellajs/cella-cli/commit/4d182c79d9f7ee4b32a1fd621ca43ec34358ac5e))

## [0.14.2](https://github.com/cellajs/cella-cli/compare/cli-0.14.1...cli-0.14.2) (2026-12-08)


### 🐞 Bug fixes

* **audit:** a package that is a dependency in one workspace and a devDependency in another is one row ([#153](https://github.com/cellajs/cella-cli/issues/153)) ([abd0ab5](https://github.com/cellajs/cella-cli/commit/abd0ab5c66c3ecd15555cf6b15f351a36936a510))
* **infra:** the edge sends a twelve-character share code to its preview ([#156](https://github.com/cellajs/cella-cli/issues/156)) ([05aedde](https://github.com/cellajs/cella-cli/commit/05aeddea4ea2c1468d9ebe9b1d5a01167c71a69f))

## [0.14.1](https://github.com/cellajs/cella-cli/compare/cli-0.14.0...cli-0.14.1) (2026-12-03)


### 🎉 New features

* **infra:** a release deploys to one Docker host with cella infra host ([#151](https://github.com/cellajs/cella-cli/issues/151)) ([d6f64a6](https://github.com/cellajs/cella-cli/commit/d6f64a60e9e3cb99e0ec9ac8fcab77414ff14383))

## [0.14.0](https://github.com/cellajs/cella-cli/compare/cli-0.13.3...cli-0.14.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* an app has no style exceptions: the check reads the app's workspace and skips generated output ([#148](https://github.com/cellajs/cella-cli/issues/148))
* the dev command goes: no app runs its stack through it ([#145](https://github.com/cellajs/cella-cli/issues/145))

### 🎉 New features

* **adopt:** offer a file the fork added only inside a module of owner 'cella' ([1f3a2b7](https://github.com/cellajs/cella-cli/commit/1f3a2b748adc5cf52e764ad35964a13e3245545f))
* pnpm cella brand writes the brand's CSS, config values, logo components and images from the brand folder ([#150](https://github.com/cellajs/cella-cli/issues/150)) ([387abf4](https://github.com/cellajs/cella-cli/commit/387abf4b4f551bfb619b91b9538e16153fc93643))


### 🐞 Bug fixes

* **infra:** an apply never changes the engine of a running database instance ([#143](https://github.com/cellajs/cella-cli/issues/143)) ([83154c9](https://github.com/cellajs/cella-cli/commit/83154c9cdd33830bc3ab236ecfb052ceb839d351))
* **infra:** the engine pins the Node 26.14.0 images ([#149](https://github.com/cellajs/cella-cli/issues/149)) ([881eb08](https://github.com/cellajs/cella-cli/commit/881eb08c8ec0eada6255de99d7345a08bf1c957f))
* **style:** exempt cella/cella.alignments.json from source-control-term, since align mark --missed copies a note into it ([1f3a2b7](https://github.com/cellajs/cella-cli/commit/1f3a2b748adc5cf52e764ad35964a13e3245545f))
* **upgrade:** name the refs the trunk is compared with, without claiming the trunk moves when it is checked out elsewhere ([1f3a2b7](https://github.com/cellajs/cella-cli/commit/1f3a2b748adc5cf52e764ad35964a13e3245545f))
* **upgrade:** print each alignment mark the upgrade clears, so a mark no pull request reported yet is seen ([1f3a2b7](https://github.com/cellajs/cella-cli/commit/1f3a2b748adc5cf52e764ad35964a13e3245545f))
* **upgrade:** the version gate runs the required CLI through pnpm dlx, so the app commits no CLI bump ahead of the merge ([1f3a2b7](https://github.com/cellajs/cella-cli/commit/1f3a2b748adc5cf52e764ad35964a13e3245545f))


### 🔧 Small improvements

* an app has no style exceptions: the check reads the app's workspace and skips generated output ([#148](https://github.com/cellajs/cella-cli/issues/148)) ([7ea4dd0](https://github.com/cellajs/cella-cli/commit/7ea4dd0d9098e7ff2b68a945b64f5db5610ccb33))
* the Compose model, the static env and the env files know no placement ([#147](https://github.com/cellajs/cella-cli/issues/147)) ([cf5a17d](https://github.com/cellajs/cella-cli/commit/cf5a17d7d0bbe40fa135a827f607f2fd51e5e069))
* the dev command goes: no app runs its stack through it ([#145](https://github.com/cellajs/cella-cli/issues/145)) ([f182ace](https://github.com/cellajs/cella-cli/commit/f182ace06a9071c21278ec84c3e03f72d5828a9e))

## [0.13.3](https://github.com/cellajs/cella-cli/compare/cli-0.13.2...cli-0.13.3) (2026-12-02)


### 🎉 New features

* the style rules read the app stylesheet that imports the Tailwind entry ([#141](https://github.com/cellajs/cella-cli/issues/141)) ([49e6b62](https://github.com/cellajs/cella-cli/commit/49e6b623995561da129d00a9aa710c9c49e4e6ce))

## [0.13.2](https://github.com/cellajs/cella-cli/compare/cli-0.13.1...cli-0.13.2) (2026-11-30)


### 🐞 Bug fixes

* **align:** an alignment that shares its commit lists only the files of it that its README names or its grep hits ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **align:** an alignment's grep leaves the app's drizzle migrations out of its hits ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **style:** a changed line is upstream's only where a diff against upstream's copy keeps it, and CI reads that copy too ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **style:** motion-timing admits an app's own --ease-* tokens declared in frontend/src/styling/app.css ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **testbed:** stop kills what ignores SIGTERM and names a process still listening instead of printing stopped ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **upgrade:** the kept-app-version warning and its review page section leave out generated files ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))
* **upgrade:** the review page reads each diff untrimmed, so a hunk ending in a blank line parses as git counts it ([3594b87](https://github.com/cellajs/cella-cli/commit/3594b87ff96eb72e981d98d8c14e4939f84c47ed))

## [0.13.1](https://github.com/cellajs/cella-cli/compare/cli-0.13.0...cli-0.13.1) (2026-11-30)


### 🎉 New features

* **upgrade:** a file with .app. in its name is pinned by name, and a file upstream moved and edited is followed ([#137](https://github.com/cellajs/cella-cli/issues/137)) ([54e75ff](https://github.com/cellajs/cella-cli/commit/54e75ffe4e434a065e54a0ee06307d05e0cf567d))

## [0.13.0](https://github.com/cellajs/cella-cli/compare/cli-0.12.2...cli-0.13.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* an alignment mark records its outcome, the upgrade report lists marked auto-merged files, and an unrendered base fails its check ([#136](https://github.com/cellajs/cella-cli/issues/136))

### 🎉 New features

* an alignment mark records its outcome, the upgrade report lists marked auto-merged files, and an unrendered base fails its check ([#136](https://github.com/cellajs/cella-cli/issues/136)) ([2dd2b46](https://github.com/cellajs/cella-cli/commit/2dd2b46d6f292cccfd75e82e829b23aa7f69fef5))
* **infra:** an app keeps its own deployment lines in cella/infra/description.app.yml ([#134](https://github.com/cellajs/cella-cli/issues/134)) ([45cab02](https://github.com/cellajs/cella-cli/commit/45cab02c74fb0140a6c78b5fa23788daeb526a50))

## [0.12.2](https://github.com/cellajs/cella-cli/compare/cli-0.12.1...cli-0.12.2) (2026-11-29)


### 🐞 Bug fixes

* **upgrade:** an entry upstream dropped stays only for the app's own use, not a mention ([#132](https://github.com/cellajs/cella-cli/issues/132)) ([bd32156](https://github.com/cellajs/cella-cli/commit/bd32156dd61e9d772d95062eec44f46d85ec91dc))

## [0.12.1](https://github.com/cellajs/cella-cli/compare/cli-0.12.0...cli-0.12.1) (2026-11-28)


### 🎉 New features

* **dev:** cella dev runs the app's dev stack with a record, and each tool's details move to its own README ([#130](https://github.com/cellajs/cella-cli/issues/130)) ([b158c0d](https://github.com/cellajs/cella-cli/commit/b158c0db95b79772bc498eebd0e42193938749e2))
* **infra:** the infra CLI calls the first run of an environment its install ([#129](https://github.com/cellajs/cella-cli/issues/129)) ([9e882c9](https://github.com/cellajs/cella-cli/commit/9e882c922f9da983a8dfcec70824ff95d131ec52))
* style rules for child spacing and motion timing, and infra refuses a service slug the load balancer names ([#131](https://github.com/cellajs/cella-cli/issues/131)) ([570ceca](https://github.com/cellajs/cella-cli/commit/570ceca8a144f7d56725b06c93fa9bb9d6095f3a))


### 🐞 Bug fixes

* **infra:** the machine's agent restarts an app container that stopped answering ([#127](https://github.com/cellajs/cella-cli/issues/127)) ([1d42075](https://github.com/cellajs/cella-cli/commit/1d420754f094b4b2807fc743e021cc1515de2d75))

## [0.12.0](https://github.com/cellajs/cella-cli/compare/cli-0.11.0...cli-0.12.0) (2026-11-27)


### ⚠ BREAKING CHANGES

* **infra:** infra keeps the cella cli header with a production badge, steps back, and its menus show commands ([#125](https://github.com/cellajs/cella-cli/issues/125))

### 🎉 New features

* **infra:** infra keeps the cella cli header with a production badge, steps back, and its menus show commands ([#125](https://github.com/cellajs/cella-cli/issues/125)) ([e1b7465](https://github.com/cellajs/cella-cli/commit/e1b746560e9b4572f6761de7c4d7157a48bd87e4))

## [0.11.0](https://github.com/cellajs/cella-cli/compare/cli-0.10.0...cli-0.11.0) (2026-11-27)


### ⚠ BREAKING CHANGES

* **infra:** the app's infra files live in cella/infra, and the engine runs its tasks by its own command ([#123](https://github.com/cellajs/cella-cli/issues/123))
* **infra:** the app describes its deployment in one file, infra/description.yml ([#121](https://github.com/cellajs/cella-cli/issues/121))

### 🎉 New features

* **infra:** the app describes its deployment in one file, infra/description.yml ([#121](https://github.com/cellajs/cella-cli/issues/121)) ([8d86bdd](https://github.com/cellajs/cella-cli/commit/8d86bdd882593975c363003396f0f9332b3c29f1))
* **infra:** the app's infra files live in cella/infra, and the engine runs its tasks by its own command ([#123](https://github.com/cellajs/cella-cli/issues/123)) ([605a632](https://github.com/cellajs/cella-cli/commit/605a6329f3d0b0c2f61fcce2ffa8f58479c72814))

## [0.10.0](https://github.com/cellajs/cella-cli/compare/cli-0.9.1...cli-0.10.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* `cella infra` refuses a flag it does not know, and the menu, the help and the prompts read as one CLI ([#120](https://github.com/cellajs/cella-cli/issues/120))
* the deploy engine follows the package's conventions and loses its dead code, and Deploy now is deploy-now ([#119](https://github.com/cellajs/cella-cli/issues/119))
* a key rotation ends what a lost deploy key stored, env files quote every value, a clean upgrade stops for review ([#118](https://github.com/cellajs/cella-cli/issues/118))

### 🎉 New features

* `cella infra` refuses a flag it does not know, and the menu, the help and the prompts read as one CLI ([#120](https://github.com/cellajs/cella-cli/issues/120)) ([efe5a0d](https://github.com/cellajs/cella-cli/commit/efe5a0d7a0648296eda2904c5a5991ca158afe20))


### 🐞 Bug fixes

* a key rotation ends what a lost deploy key stored, env files quote every value, a clean upgrade stops for review ([#118](https://github.com/cellajs/cella-cli/issues/118)) ([d9a98c9](https://github.com/cellajs/cella-cli/commit/d9a98c9c2a9a77f38be1f0b9061f14fede5cfa41))
* the upgrade guard skips other repositories' pull requests, and nine smaller security fixes ([#115](https://github.com/cellajs/cella-cli/issues/115)) ([aa540aa](https://github.com/cellajs/cella-cli/commit/aa540aad91c17d56612fcb7c7d83eed5e93bf26e))


### 🔧 Small improvements

* the deploy engine follows the package's conventions and loses its dead code, and Deploy now is deploy-now ([#119](https://github.com/cellajs/cella-cli/issues/119)) ([84ba9a6](https://github.com/cellajs/cella-cli/commit/84ba9a6be27507ddbe2a51240884e1cf161a9927))

## [0.9.1](https://github.com/cellajs/cella-cli/compare/cli-0.9.0...cli-0.9.1) (2026-11-26)


### 🐞 Bug fixes

* **infra:** a task that fails without throwing ends `cella infra` with its exit code ([#113](https://github.com/cellajs/cella-cli/issues/113)) ([d2ddbaa](https://github.com/cellajs/cella-cli/commit/d2ddbaaf4df94ab9515f6cf6bfe0d9d5a586253a))

## [0.9.0](https://github.com/cellajs/cella-cli/compare/cli-0.8.4...cli-0.9.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* **infra:** the deploy engine ships in the CLI, and `cella infra` runs it in process ([#111](https://github.com/cellajs/cella-cli/issues/111))

### 🎉 New features

* **infra:** the deploy engine ships in the CLI, and `cella infra` runs it in process ([#111](https://github.com/cellajs/cella-cli/issues/111)) ([93ff78a](https://github.com/cellajs/cella-cli/commit/93ff78a7f492df65bed6afd0db56e72aca059a1a))

## [0.8.4](https://github.com/cellajs/cella-cli/compare/cli-0.8.3...cli-0.8.4) (2026-11-25)


### 🎉 New features

* **infra:** `cella infra` hands its words to the app's infra CLI ([#109](https://github.com/cellajs/cella-cli/issues/109)) ([9a09fe0](https://github.com/cellajs/cella-cli/commit/9a09fe0407b29caec119b19825cd82a48318f0ac))
* **pentest:** the probe calls as a member and signed out, ZAP scans signed in, and report --pdf writes a report ([#110](https://github.com/cellajs/cella-cli/issues/110)) ([5ee0f52](https://github.com/cellajs/cella-cli/commit/5ee0f52c02b3112c3ec1f15ed0d5d82cc365e351))


### 🐞 Bug fixes

* **bench:** the scenario list is drawn like the menu, and every menu erases itself once answered ([#105](https://github.com/cellajs/cella-cli/issues/105)) ([9d190dd](https://github.com/cellajs/cella-cli/commit/9d190dd394e84bc912e341c74ed9f7026395ab0f))

## [0.8.3](https://github.com/cellajs/cella-cli/compare/cli-0.8.2...cli-0.8.3) (2026-11-17)


### 🎉 New features

* **audit:** a report in a terminal ends by asking whether to update packages ([#104](https://github.com/cellajs/cella-cli/issues/104)) ([43fe665](https://github.com/cellajs/cella-cli/commit/43fe6656ddb8d7e32694cff90e40d77ab2556053))
* **audit:** the security report opens with a verdict on the installed workspace ([#103](https://github.com/cellajs/cella-cli/issues/103)) ([1def56d](https://github.com/cellajs/cella-cli/commit/1def56dd7b083ad2b28f941033125568ae3d637b))
* **menu:** the menu opens under the cella logo, with no question line and a plain quit ([#101](https://github.com/cellajs/cella-cli/issues/101)) ([7ff7e4d](https://github.com/cellajs/cella-cli/commit/7ff7e4d7da7b26f7b90e0eea2e1814a02b23c4d0))

## [0.8.2](https://github.com/cellajs/cella-cli/compare/cli-0.8.1...cli-0.8.2) (2026-11-16)


### 🐞 Bug fixes

* **release:** the release smoke names distributionOf, and CI runs the smoke on every PR ([#99](https://github.com/cellajs/cella-cli/issues/99)) ([f08efa6](https://github.com/cellajs/cella-cli/commit/f08efa63459a8f706782fe7b772271528b1b737f))

## [0.8.1](https://github.com/cellajs/cella-cli/compare/cli-0.8.0...cli-0.8.1) (2026-11-16)


### 🎉 New features

* **bench:** --rtt emulates a network round trip on every request and stream, and baselines compare within one ([f90170c](https://github.com/cellajs/cella-cli/commit/f90170c4a5a213803ff1c6eb702d4e2f918ff99b))
* **bench:** distributionOf gives the percentiles of samples a scenario held ([f90170c](https://github.com/cellajs/cella-cli/commit/f90170c4a5a213803ff1c6eb702d4e2f918ff99b))
* **bench:** vu.client() gives a VU one more simulated person on a connection of its own ([f90170c](https://github.com/cellajs/cella-cli/commit/f90170c4a5a213803ff1c6eb702d4e2f918ff99b))


### 🐞 Bug fixes

* **bench:** a stream its VU left open ends with the VU ([f90170c](https://github.com/cellajs/cella-cli/commit/f90170c4a5a213803ff1c6eb702d4e2f918ff99b))
* **upgrade:** a fetch of the upstream remote never writes the app's refs/tags ([ca48987](https://github.com/cellajs/cella-cli/commit/ca48987c83b0b90a95c30394b15c0a7fb840b3c5))
* **upgrade:** a template file upstream moves into a protected path arrives with upstream's content ([ca48987](https://github.com/cellajs/cella-cli/commit/ca48987c83b0b90a95c30394b15c0a7fb840b3c5))
* **upgrade:** the config gate reports a renamed entry as a rename, and stops only when nothing protects the new path ([ca48987](https://github.com/cellajs/cella-cli/commit/ca48987c83b0b90a95c30394b15c0a7fb840b3c5))

## [0.8.0](https://github.com/cellajs/cella-cli/compare/cli-0.7.4...cli-0.8.0) (2026-11-14)


### ⚠ BREAKING CHANGES

* `cella align --show|--run|--mark <id>` are `cella align show|run|mark <id>` and `align --extract` is gone; `cella audit` reports and writes nothing (it was `audit --list`), and `cella audit fix` asks and writes.
* `upgrade`, `audit` and `adopt` exit 1 where they printed a failure and exited 0 (conflicts open, failed checks, a refused push, a registry that gave no answer), `pentest` exits 1 when a scanner did not run, and a usage or runtime error exits 2.
* in `cella/cella.config.ts` the keys of `settings` and `overrides` move to the top level, `releaseBase` is `trunk` and `mergePackageJson: false` is `packageJsonKeys: false`; the 0.7 shape loads with a warning until 1.0.
* in an app's adapter files `SignedIn` is `Session` and its `cookie` string is `header`, a11y's `scope` is `states`, `cella/pentest.ts` uses `definePentestBase`, and a pentest delta joins the base's lists and drops entries with `remove`; `@cellajs/cli/drive` exports `loadPlaywright`, `mintSession` and `signOut`.
* `shared/config/vocabulary-allowlist.ts` is `shared/config/style-exceptions.ts` exporting `styleExceptions: StyleExceptions` (the old file loads with a warning until 1.0); `@cellajs/cli/style` no longer exports `openRepository`, and `repoFiles` and `loadTailwindNode` take the repository root; findings print on stdout.
* bench's `maxErrorRate` is `maxErrorShare`, `beforeAll` takes no `skipSeed`, `vu.ws`, `http.put` and `http.request` are gone, and baselines move to `cella-bench@2` because SSE connects left `http.response_time`.
* `@cellajs/cli` has no root export or `main`; `engines.node` is `>=26` and `os` is darwin and linux.
* the `sync` alias, `CELLA_FORK_PATH`, `refs/cella/last-sync` and the `cella/sync` branch prefix are gone: an app that last upgraded under a CLI before 0.6 upgrades once under 0.7 first.

### 🎉 New features

* `align` and `audit` take jobs: `align show|run|mark <id>`, `audit` reports and `audit fix` writes ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* bench names its limits as shares, reports `rejected`, and times SSE connects apart ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* every command follows one exit-code rule: 0 done, 1 a check failed or a person must act, 2 an error ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* one adapter vocabulary for a11y, pentest and screenshots: `define*`, one `Session`, `states` ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* one rule contract for the style gate, with an app's exceptions keyed by rule id ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* the config is flat: `ignored`, `pinned` and `trunk` beside the upstream keys ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* the package names its public surface: every subpath lists its exports, and the root export is gone ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))


### 🐞 Bug fixes

* **a11y:** the audit reads the current template's language keys, and the report describes the production app ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **align:** `--json` always prints its payload, and a failed read of the alignments in range stops the upgrade ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **audit:** `semver` reads advisory ranges, each feed is asked once, and a failed install removes a lockfile it wrote ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **i18n:** `status` survives a locale folder name `Intl` refuses, and `rename` loads TypeScript before it writes ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **pentest:** `--json` keeps stdout for the payload on a first run, and the adapter loads through the app's tsx ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **style:** the gate names what it skipped without origin/main, and the `, so` rule reads wrapped sentences ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **upgrade:** a pinned file that upstream deleted is kept, a path with glob characters is a literal, and a case-only move of a protected file keeps the file ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **upgrade:** a rerun never commits a merge the engine did not finish, and a failed git read stops the run ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **upgrade:** git's merge decides every file that is not protected: an app-only file, an upstream move onto app content and an edited move no longer lose data ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* **upgrade:** ignored images an app does not keep leave the kept-fork-version list ([#92](https://github.com/cellajs/cella-cli/issues/92)) ([5be4dc8](https://github.com/cellajs/cella-cli/commit/5be4dc8b2cde342e98f96f892e720c13255b64f6))
* words after `--` belong to the command, a bare `cella` without a terminal prints the help, and `FORCE_COLOR=0` turns color off ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))


### 🔧 Small improvements

* drop the compatibility with CLI versions before 0.6 ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))
* one folder per command, one command model, and the upgrade and analyze commands read as their stages ([9884f05](https://github.com/cellajs/cella-cli/commit/9884f050ec36ce89e0f9bcb2a359f0da6f9b26af))

## [0.7.4](https://github.com/cellajs/cella-cli/compare/cli-0.7.3...cli-0.7.4) (2026-11-13)


### 🎉 New features

* **stats:** stats runs in any git repository, and an agents file asks for a Size section ([#89](https://github.com/cellajs/cella-cli/issues/89)) ([6661f6e](https://github.com/cellajs/cella-cli/commit/6661f6e4b39a5d035e5a4c5548bdedaaeb527579))

## [0.7.3](https://github.com/cellajs/cella-cli/compare/cli-0.7.2...cli-0.7.3) (2026-11-12)


### 🐞 Bug fixes

* seven upgrade, align, style and i18n frictions apps hit after upgrading ([#86](https://github.com/cellajs/cella-cli/issues/86)) ([932d0b0](https://github.com/cellajs/cella-cli/commit/932d0b00c226ca6d878ec97fa09304a7ad0a4ddf))

## [0.7.2](https://github.com/cellajs/cella-cli/compare/cli-0.7.1...cli-0.7.2) (2026-11-10)


### 🎉 New features

* **shoot:** a shot can take one color mode and a format of its own, jpg included ([#84](https://github.com/cellajs/cella-cli/issues/84)) ([50545c3](https://github.com/cellajs/cella-cli/commit/50545c3aca9e1fabebf38c4cf031c7a372b6a094))

## [0.7.1](https://github.com/cellajs/cella-cli/compare/cli-0.7.0...cli-0.7.1) (2026-11-09)


### 🎉 New features

* **style:** long paragraphs, and ", so" tails on changed lines, are findings ([#81](https://github.com/cellajs/cella-cli/issues/81)) ([eaa73e1](https://github.com/cellajs/cella-cli/commit/eaa73e1c2f8bbaff0f82ff87eb59795f17cecd96))
* the menu fits the terminal, and testbed leaves it for pnpm testbed ([#83](https://github.com/cellajs/cella-cli/issues/83)) ([bc21910](https://github.com/cellajs/cella-cli/commit/bc21910aa598e3359a53d5e512979b530f5a7561))

## [0.7.0](https://github.com/cellajs/cella-cli/compare/cli-0.6.7...cli-0.7.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* drop the forks service, and the screenshots and contributions commands become shoot and adopt ([#79](https://github.com/cellajs/cella-cli/issues/79))

### 🔧 Small improvements

* drop the forks service, and the screenshots and contributions commands become shoot and adopt ([#79](https://github.com/cellajs/cella-cli/issues/79)) ([70fb060](https://github.com/cellajs/cella-cli/commit/70fb060d854672a9d9cbc34b0ec432a714462aaf))

## [0.6.7](https://github.com/cellajs/cella-cli/compare/cli-0.6.6...cli-0.6.7) (2026-11-08)


### 🐞 Bug fixes

* a moved protected file travels by its own path, a pin arrives before its file exists, and stops explain more ([#76](https://github.com/cellajs/cella-cli/issues/76)) ([55ec284](https://github.com/cellajs/cella-cli/commit/55ec284174abef749e78c80405b07b9d18a1981e))
* read an app's env file at the repo root, falling back to backend/ ([#78](https://github.com/cellajs/cella-cli/issues/78)) ([de0c5f3](https://github.com/cellajs/cella-cli/commit/de0c5f3aeaf117193c0db9811650dfe6ca4a6f85))

## [0.6.6](https://github.com/cellajs/cella-cli/compare/cli-0.6.5...cli-0.6.6) (2026-11-06)


### 🎉 New features

* the tools find translations in shared/locales, and a protected file upstream moves keeps the app's copy ([#74](https://github.com/cellajs/cella-cli/issues/74)) ([ce9d005](https://github.com/cellajs/cella-cli/commit/ce9d00548c866f928f193e404688499350a1f4d1))

## [0.6.5](https://github.com/cellajs/cella-cli/compare/cli-0.6.4...cli-0.6.5) (2026-11-06)


### 🎉 New features

* screenshots shoot the app's showcase, on a testbed no other tool shares ([#72](https://github.com/cellajs/cella-cli/issues/72)) ([ea42d4e](https://github.com/cellajs/cella-cli/commit/ea42d4ed54b32fbbcac9721eba86fdcd8d196a23))

## [0.6.4](https://github.com/cellajs/cella-cli/compare/cli-0.6.3...cli-0.6.4) (2026-11-06)


### 🐞 Bug fixes

* the release smoke test reads the command usage, and the hero phone's code colors pass the text-color rule ([#70](https://github.com/cellajs/cella-cli/issues/70)) ([e44af56](https://github.com/cellajs/cella-cli/commit/e44af560bb1e9ee34dcf8b12e1de972152bb222e))

## [0.6.3](https://github.com/cellajs/cella-cli/compare/cli-0.6.2...cli-0.6.3) (2026-11-06)


### 🎉 New features

* testbed, bench, a11y, screenshots, i18n, style and pentest commands in the CLI ([#68](https://github.com/cellajs/cella-cli/issues/68)) ([34fa183](https://github.com/cellajs/cella-cli/commit/34fa18381a095d234d391f4f17abaab21bab9bce))

## [0.6.2](https://github.com/cellajs/cella-cli/compare/cli-0.6.1...cli-0.6.2) (2026-11-02)


### 🐞 Bug fixes

* no identical-pin warning for files the template pins itself ([#66](https://github.com/cellajs/cella-cli/issues/66)) ([87bb688](https://github.com/cellajs/cella-cli/commit/87bb6883d4bc298db5aaa6a51e4b3d569f7e3bb7))

## [0.6.1](https://github.com/cellajs/cella-cli/compare/cli-0.6.0...cli-0.6.1) (2026-10-31)


### 🎉 New features

* **audit:** print what pnpm audit reports before the update prompt ([#64](https://github.com/cellajs/cella-cli/issues/64)) ([daf4ecd](https://github.com/cellajs/cella-cli/commit/daf4ecd587a8be6a933553aecf0cff959328eb66))

## [0.6.0](https://github.com/cellajs/cella-cli/compare/cli-0.5.0...cli-0.6.0) (2026-10-28)


### ⚠ BREAKING CHANGES

* the public config type `PackageJsonSyncKey` is `PackageJsonKey`, and `align --json` reports `breaking` in place of `syncBreaking`.

### 🎉 New features

* pnpm cella sync is now pnpm cella upgrade, leaving "sync" to cella's sync engine ([#62](https://github.com/cellajs/cella-cli/issues/62)) ([cbec418](https://github.com/cellajs/cella-cli/commit/cbec4189bc4c5167f42388f66870b61630207e16))

## [0.5.0](https://github.com/cellajs/cella-cli/compare/cli-0.4.2...cli-0.5.0) (2026-10-25)


### ⚠ BREAKING CHANGES

* migration notes become alignments: pnpm cella align, and each one says how it is caught and what to grep for ([#58](https://github.com/cellajs/cella-cli/issues/58))

### 🎉 New features

* **analyze:** a shorter run that ends on next steps, and a review page that fits the browser ([#61](https://github.com/cellajs/cella-cli/issues/61)) ([689fcd2](https://github.com/cellajs/cella-cli/commit/689fcd2a0b0edfee3f2fb9ac50750f0cbd406c1f))
* migration notes become alignments: pnpm cella align, and each one says how it is caught and what to grep for ([#58](https://github.com/cellajs/cella-cli/issues/58)) ([d65995e](https://github.com/cellajs/cella-cli/commit/d65995ea3e8343e704a572b884a367ffb3d9a69e))


### 🐞 Bug fixes

* **sync:** open the sync PR through the GitHub REST API, so it also opens from a cloud session ([#59](https://github.com/cellajs/cella-cli/issues/59)) ([f1351e5](https://github.com/cellajs/cella-cli/commit/f1351e54df2636d1312d8581187e0036596888f7))

## [0.4.2](https://github.com/cellajs/cella-cli/compare/cli-0.4.1...cli-0.4.2) (2026-10-24)


### 🎉 New features

* **audit:** report the security fixes this machine's Node, pnpm and gh miss ([#56](https://github.com/cellajs/cella-cli/issues/56)) ([1a7b5cb](https://github.com/cellajs/cella-cli/commit/1a7b5cbff4887f34f41d8c02cb1ed6baa835f474))


### 🐞 Bug fixes

* **audit:** a package that two workspaces list under different dependency types gets updated ([#55](https://github.com/cellajs/cella-cli/issues/55)) ([235a585](https://github.com/cellajs/cella-cli/commit/235a5851c830e4aae2a09dc500e76096a1ce600e))

## [0.4.1](https://github.com/cellajs/cella-cli/compare/cli-0.4.0...cli-0.4.1) (2026-10-22)


### 🎉 New features

* analyze and sync write one review page with the diff of every file they list ([#51](https://github.com/cellajs/cella-cli/issues/51)) ([5ca9542](https://github.com/cellajs/cella-cli/commit/5ca954207c45f5dffb4ec8d5171caf8120e678c9))
* **audit:** runtime pins join the update table, and a run asks once and installs once ([#52](https://github.com/cellajs/cella-cli/issues/52)) ([3ffcf6e](https://github.com/cellajs/cella-cli/commit/3ffcf6e48dadefede299febfa74eeee21e7666ed))


### 🐞 Bug fixes

* **deps:** installs run pnpm 11.28.7, which fixes three high advisories in 11.8.0 ([#53](https://github.com/cellajs/cella-cli/issues/53)) ([b7eeaa0](https://github.com/cellajs/cella-cli/commit/b7eeaa0195e1da422e953443667398ef2512042a))

## [0.4.0](https://github.com/cellajs/cella-cli/compare/cli-0.3.3...cli-0.4.0) (2026-10-15)


### ⚠ BREAKING CHANGES

* sync loses --hard, --unpinned and --log; forks loses --hard and --log; analyze loses --log, --diff and --open-diff. The legacy root cella.config.ts path is no longer read, and fileLinkMode: 'local' fails config validation.
* **audit:** `--check-overrides` is removed (`--list` reports which overrides stay and which go), and the `pnpm audit --fix override` entry is gone from the update prompt.

### 🎉 New features

* **audit:** security overrides are rebuilt from a fresh audit on every run ([#45](https://github.com/cellajs/cella-cli/issues/45)) ([ac3041f](https://github.com/cellajs/cella-cli/commit/ac3041f333b6420782c02c815136d92facf892f5))
* **sync:** --unpinned returns, lifting every pin for one run, and analyze previews it ([#48](https://github.com/cellajs/cella-cli/issues/48)) ([08e1d04](https://github.com/cellajs/cella-cli/commit/08e1d0409152ab80a6450a54f70a52ac1b4463dd))


### 🐞 Bug fixes

* **audit:** outdated packages show up when pnpm warns about the Node version ([#49](https://github.com/cellajs/cella-cli/issues/49)) ([aeca882](https://github.com/cellajs/cella-cli/commit/aeca88268a9b26577aac131b8f086ee90d568e47))
* **sync:** the sync PR keeps its versioned title, scripts keep upstream's order, and pins that do nothing warn ([#50](https://github.com/cellajs/cella-cli/issues/50)) ([9176504](https://github.com/cellajs/cella-cli/commit/9176504d7d6a7d43f338b0f328d2e4229990a521))


### 🔧 Small improvements

* trim the CLI by 2,900 lines: dead analyze worktree, unused flags, one helper per git operation ([#47](https://github.com/cellajs/cella-cli/issues/47)) ([d1030d9](https://github.com/cellajs/cella-cli/commit/d1030d9e636c463dc640f7a6e86f7ec783b2ab42))

## [0.3.3](https://github.com/cellajs/cella-cli/compare/cli-0.3.2...cli-0.3.3) (2026-10-12)


### 🐞 Bug fixes

* **sync:** release tracking finds version tags without the v prefix ([#43](https://github.com/cellajs/cella-cli/issues/43)) ([3e38dd6](https://github.com/cellajs/cella-cli/commit/3e38dd601e52bce5677a1a7f456895faac914ffe))

## [0.3.2](https://github.com/cellajs/cella-cli/compare/cli-0.3.1...cli-0.3.2) (2026-10-08)


### 🎉 New features

* **stats:** count what a branch changed by kind of file with --since ([#42](https://github.com/cellajs/cella-cli/issues/42)) ([302bd9f](https://github.com/cellajs/cella-cli/commit/302bd9f02d7ba8bf691acac93198122cebb17353))
* **sync:** stop before the merge when upstream changed its sync config, add migrate --run ([#39](https://github.com/cellajs/cella-cli/issues/39)) ([03ad3eb](https://github.com/cellajs/cella-cli/commit/03ad3eb65bc268318743be11fb500a9260688624))


### 🔧 Small improvements

* code consistency pass against cella house style ([#41](https://github.com/cellajs/cella-cli/issues/41)) ([b673615](https://github.com/cellajs/cella-cli/commit/b67361555ad3dc06493dc1e764900e659e8f26d4))

## [0.3.1](https://github.com/cellajs/cella-cli/compare/cli-0.3.0...cli-0.3.1) (2026-10-02)


### 🎉 New features

* **sync:** sync from a worktree, pin the upstream ref with --ref, sync package type ([#37](https://github.com/cellajs/cella-cli/issues/37)) ([63870a3](https://github.com/cellajs/cella-cli/commit/63870a32ff387378ecd7f438c73fc725764b79ec))

## [0.3.0](https://github.com/cellajs/cella-cli/compare/cli-0.2.3...cli-0.3.0) (2026-10-02)


### ⚠ BREAKING CHANGES

* **sync:** `cella sync --direct-merge` is no longer accepted. Merge the sync PR by hand.

### 🎉 New features

* **migrate:** read upstream migration notes in place and track open ones ([#34](https://github.com/cellajs/cella-cli/issues/34)) ([10c14e0](https://github.com/cellajs/cella-cli/commit/10c14e07910abfad94bf884bf6ddba88795c01b7))
* **sync:** stop when upstream needs a newer CLI ([#30](https://github.com/cellajs/cella-cli/issues/30)) ([7c22d35](https://github.com/cellajs/cella-cli/commit/7c22d35fbeb1da6c1289f25f720ff53b0e807ebd))


### 🔧 Small improvements

* **sync:** remove --direct-merge ([#31](https://github.com/cellajs/cella-cli/issues/31)) ([f1a990b](https://github.com/cellajs/cella-cli/commit/f1a990b65a190c0ccaf54c1f7805b6b996b458e6))

## [0.2.3](https://github.com/cellajs/cella-cli/compare/cli-0.2.2...cli-0.2.3) (2026-10-01)


### 🎉 New features

* **analyze:** report upstream override entries and ignored paths only upstream changed ([#27](https://github.com/cellajs/cella-cli/issues/27)) ([dde3e55](https://github.com/cellajs/cella-cli/commit/dde3e55b6479a830db7bd599579c03b3331bc0a6))


### 🐞 Bug fixes

* **stats:** clarify labels for code files and package breakdown ([#28](https://github.com/cellajs/cella-cli/issues/28)) ([261ccf4](https://github.com/cellajs/cella-cli/commit/261ccf4f96fcddca1766e70196a98c6ecb63d376))

## [0.2.2](https://github.com/cellajs/cella-cli/compare/cli-0.2.1...cli-0.2.2) (2026-09-29)


### 🎉 New features

* **packages:** merge package.json keys three-way against the merge-base ([#25](https://github.com/cellajs/cella-cli/issues/25)) ([8f890ad](https://github.com/cellajs/cella-cli/commit/8f890ad11cc8c96beca4400291fc26e7e82812a8))


### 🐞 Bug fixes

* handle unknown ([ad11d6c](https://github.com/cellajs/cella-cli/commit/ad11d6c10f73fc6075ba83391bf0461f8a7c5198))

## [0.2.1](https://github.com/cellajs/cella-cli/compare/cli-0.2.0...cli-0.2.1) (2026-09-23)


### 🎉 New features

* **analyze:** surface pinned files that are behind upstream ([#21](https://github.com/cellajs/cella-cli/issues/21)) ([411a788](https://github.com/cellajs/cella-cli/commit/411a788f695f701340a4a26e0f3248eeb90420c6))
* **packages:** sync package.json exports, add-only ([#22](https://github.com/cellajs/cella-cli/issues/22)) ([e59b8c5](https://github.com/cellajs/cella-cli/commit/e59b8c5eb87e8a5e1fc1f2106c464ddd870ea84d))
* require Node.js 26 ([#24](https://github.com/cellajs/cella-cli/issues/24)) ([8143536](https://github.com/cellajs/cella-cli/commit/81435365942fc4fe8661db48af7b9cf59f8803c3))

## [0.2.0](https://github.com/cellajs/cella-cli/compare/cli-0.1.1...cli-0.2.0) (2026-08-13)


### ⚠ BREAKING CHANGES

* **sync:** `cella sync` no longer pushes/opens the PR in the same run that commits the merge; rerun it on the committed branch to ship.

### 🎉 New features

* **sync:** commit and ship in separate runs, no flag needed ([#19](https://github.com/cellajs/cella-cli/issues/19)) ([42b2216](https://github.com/cellajs/cella-cli/commit/42b22168e53ff052471985e2319ad91442ec33af))

## [0.1.1](https://github.com/cellajs/cella-cli/compare/cli-0.1.0...cli-0.1.1) (2026-08-03)


### 🐞 Bug fixes

* **sync:** recognize legacy config path on the cella/ move + warn on masking pins ([#17](https://github.com/cellajs/cella-cli/issues/17)) ([7818c13](https://github.com/cellajs/cella-cli/commit/7818c13a7512a3c5274da5f7e1c5195163ab73e3))

## [0.1.0](https://github.com/cellajs/cella-cli/compare/cli-0.0.6...cli-0.1.0) (2026-07-30)


### ⚠ BREAKING CHANGES

* **config:** forks must move cella.config.ts and cella.manifest.json into their cella/ folder; the CLI no longer looks at the repo root.

### 🎉 New features

* **config:** discover cella files under the cella/ folder ([#16](https://github.com/cellajs/cella-cli/issues/16)) ([872e177](https://github.com/cellajs/cella-cli/commit/872e1775e3b997d8fe31b48939eb9783d78eac5f))
* recognize defineBackendModule/defineFrontendModule in module territory scan ([#15](https://github.com/cellajs/cella-cli/issues/15)) ([2568f9e](https://github.com/cellajs/cella-cli/commit/2568f9eed5cb265e9f51c4170272705a77d87ec9))


### 🐞 Bug fixes

* **analyze:** clarify local and ahead status descriptions ([fecf3a0](https://github.com/cellajs/cella-cli/commit/fecf3a02fdb0f6201054b6ad26073d41246bdfad))
* **forks:** support running from a linked git worktree ([ef4138a](https://github.com/cellajs/cella-cli/commit/ef4138ac5650a2acd8f29d85a4e7613ab8daaa9a))
* stats without stories ([2f2a1cf](https://github.com/cellajs/cella-cli/commit/2f2a1cf95547b10e63e5a2b954aa8afa26b53c89))
* **sync:** recover shallow clones before resolving the merge-base ([10aec72](https://github.com/cellajs/cella-cli/commit/10aec724ec8e50353063e7c6bedddd2ed6360348))

## [0.0.6](https://github.com/cellajs/cella-cli/compare/cli-0.0.5...cli-0.0.6) (2026-07-09)


### 🎉 New features

* graft recorded sync point so merges ignore squash-stale base ([#10](https://github.com/cellajs/cella-cli/issues/10)) ([2196855](https://github.com/cellajs/cella-cli/commit/21968551392f031f5e46a8ba3c6a1ea3e7e03e5c))
* warn on unmerged sync PR and add --direct-merge ([#13](https://github.com/cellajs/cella-cli/issues/13)) ([9a7411c](https://github.com/cellajs/cella-cli/commit/9a7411c0f158c1afbe1d4a8ce26d0a5826a9f9f3))

## [0.0.5](https://github.com/cellajs/cella-cli/compare/cli-0.0.4...cli-0.0.5) (2026-07-07)


### 🎉 New features

* sort contributions by most recent fork change ([#8](https://github.com/cellajs/cella-cli/issues/8)) ([bfe7400](https://github.com/cellajs/cella-cli/commit/bfe74001bfea6b1c3e7b435dcf8ade43e4c3c137))

## [0.0.4](https://github.com/cellajs/cella-cli/compare/cli-0.0.3...cli-0.0.4) (2026-07-06)


### 🎉 New features

* bootstrap scaffold sync base from Cella-Base trailer with tree-similarity fallback ([#4](https://github.com/cellajs/cella-cli/issues/4)) ([fb492d1](https://github.com/cellajs/cella-cli/commit/fb492d11b6f8c0296cc66566e74643329771a945))
* versioned sync commit subject and upstream commit list in PR body ([#6](https://github.com/cellajs/cella-cli/issues/6)) ([db63de6](https://github.com/cellajs/cella-cli/commit/db63de62a6931cbe9a9124e24e3f93340aa5bdd9))

## [0.0.3](https://github.com/cellajs/cella-cli/compare/cli-0.0.2...cli-0.0.3) (2026-07-04)


### 🎉 New features

* diff in browser ([#2](https://github.com/cellajs/cella-cli/issues/2)) ([deb997c](https://github.com/cellajs/cella-cli/commit/deb997c2394a47752df11c8c9c0ada949bdabda7))

## [0.0.2](https://github.com/cellajs/cella-cli/compare/cli-0.0.1...cli-0.0.2) (2026-07-03)


### 🎉 New features

* extract cella cli package ([de0d648](https://github.com/cellajs/cella-cli/commit/de0d648242c0583e3148d8299bb01351ab1345f6))


### 🐞 Bug fixes

* prune orphaned worktree refs ([4a49cb6](https://github.com/cellajs/cella-cli/commit/4a49cb6b07912755090e58f441736d9884a33700))
* show managed files separately in analysis ([972c3db](https://github.com/cellajs/cella-cli/commit/972c3dbb19c30003697f7944ee270ffc063ced0f))


### 🔧 Small improvements

* keep fork sync branch internal ([cefd65e](https://github.com/cellajs/cella-cli/commit/cefd65e69931afad481ffba69a493499d9c4c701))
* keep sync branch prefix internal ([3a065c0](https://github.com/cellajs/cella-cli/commit/3a065c057f9b3fbc13ca3256a98c00936d3d438b))
* run fork syncs through normal flow ([9269f41](https://github.com/cellajs/cella-cli/commit/9269f4133e21a1f6bde1626690617371645fc770))

## 0.0.1

Initial standalone package extraction.
