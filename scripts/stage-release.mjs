import { copyFileSync } from 'node:fs'
for (const file of ['bilibili.codaplugin', 'index.json', 'update.json', 'SHA256SUMS']) copyFileSync('dist/' + file, file)
