# Site Mirror Cloner

[English version](README.en.md)

Espelha uma página web e os assets que ela referencia (CSS, JS, imagens, fontes) para uma pasta local, reescreve as referências para arquivos locais e compara o resultado com o original por hash normalizado. Feito para backup, migração e auditoria visual de sites **próprios ou que você tem autorização para copiar**.

## O que ele faz

- Baixa o HTML da página e até 260 assets referenciados, seguindo assets citados dentro dos CSS/JS baixados.
- Reescreve as referências no HTML para os arquivos locais, gerando um preview navegável offline.
- Compara o HTML espelhado com o original por hash normalizado e mostra a primeira diferença quando não bate.
- Gera screenshots do site original e do espelho lado a lado para conferência visual (opcional, usa Playwright).
- Empacota o espelho em `.zip` para download (hoje só no Windows, via PowerShell).

## Como rodar

Pré-requisito: Node.js 18 ou mais novo. O servidor não tem dependências de runtime.

```bash
npm start
```

Abra `http://127.0.0.1:5178`, cole a URL da página e clique para espelhar. O resultado fica em `output/<timestamp>-<site>/`, com o preview em `/preview/<id>/index.html`.

Para os screenshots de comparação visual, instale o Playwright e o Chromium:

```bash
npm install
npx playwright install chromium
```

Sem isso, o espelho funciona igual; só os screenshots são pulados e o erro aparece no relatório do job.

A porta pode ser trocada com a variável `PORT`:

```bash
PORT=8080 npm start
```

## Limites

- Espelha **uma página**, não o site inteiro: links para outras páginas continuam apontando para o original.
- O HTML é baixado como o servidor entrega, sem executar JavaScript. Conteúdo que só aparece depois de renderização no navegador pode ficar de fora.
- Páginas atrás de login não são acessadas: a ferramenta não usa suas credenciais nem cookies.
- Teto de 260 assets por espelho e timeout de 12s por asset; assets que falham são listados no relatório do job.
- O download em `.zip` usa `Compress-Archive` do PowerShell, então só funciona no Windows. Nos outros sistemas, use a pasta `output/` direto.

## Uso responsável

Use em sites seus ou com autorização do dono: backup antes de uma migração, arquivamento de uma landing que vai sair do ar, comparação antes/depois de um redesign. Não use para republicar conteúdo, marca ou layout de terceiros como se fosse seu.

## Licença

MIT. Veja [LICENSE](LICENSE).
