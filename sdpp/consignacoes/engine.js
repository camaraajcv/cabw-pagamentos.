/* Módulo de consignações civis — execução inteiramente no navegador (GitHub Pages). */
"use strict";
function moneyCents(value) {
  const s=String(value).trim();
  if (!/^\d{1,3}(?:\.\d{3})*,\d{2}$/.test(s) && !/^\d+,\d{2}$/.test(s)) throw new Error("Valor monetário SIAPE inválido: "+s);
  const [real, cents]=s.split(",");
  return Number(real.replace(/\./g,""))*100+Number(cents);
}

function brl(cents) { return new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(cents/100); }

function decimal(cents) { if (!Number.isSafeInteger(cents)) throw new Error("Valor fora do limite de segurança."); return (cents/100).toFixed(2); }

function escapeXml(text) { return String(text??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;"); }

function linesFromItems(items) {
  const groups=[];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const x=Number(item.transform?.[4]||0), y=Number(item.transform?.[5]||0);
    let row=groups.find(g=>Math.abs(g.y-y)<=1.4);
    if (!row) {row={y,parts:[]};groups.push(row);}
    row.parts.push({x,end:x+Number(item.width||0),str:item.str});
  }
  groups.sort((a,b)=>b.y-a.y);
  return groups.map(g=>{
    const parts=g.parts.sort((a,b)=>a.x-b.x);
    let text="",right=0;
    for (const p of parts) {
      if(text && !/\s$/.test(text) && !/^\s/.test(p.str) && p.x-right>1.4) text+=" ";
      text+=p.str;
      right=Math.max(right,p.end);
    }
    return text.normalize("NFC").trimEnd();
  });
}


const DEFAULT_EXCLUDED_RUBRICS=Object.freeze(["34685","34447","30846","34742","32623"]);

/** Consolida cada rubrica que aparece no PDF, incluindo seus lançamentos e valores. */
function summarizeRubrics(rows) {
  const groups=new Map();
  for(const r of rows) {
    let group=groups.get(r.rubrica);
    if(!group) {
      group={code:r.rubrica,description:r.tipo||"",count:0,total:0};
      groups.set(r.rubrica,group);
    }
    group.count+=1;
    group.total+=r.liquido;
  }
  return [...groups.values()].sort((a,b)=>a.code.localeCompare(b.code));
}

/** Recalcula exclusivamente as rubricas a enviar, mantendo imutável a conferência SIAPE. */
function applyRubricExclusions(report, excludedCodes=DEFAULT_EXCLUDED_RUBRICS) {
  if(!report || !Array.isArray(report.rows) || report.total!==report.soma)
    throw new Error("O relatório SIAPE ainda não foi conciliado.");
  const source=excludedCodes instanceof Set?[...excludedCodes]:excludedCodes;
  if(!Array.isArray(source) || source.some(code=>typeof code!=="string"||!/^\d{5}$/.test(code)))
    throw new Error("A seleção de rubricas possui códigos inválidos.");
  const present=new Set(report.rows.map(r=>r.rubrica));
  for(const code of source) {
    if(!present.has(code) && !DEFAULT_EXCLUDED_RUBRICS.includes(code))
      throw new Error("A rubrica "+code+" não pertence ao relatório importado.");
  }
  const excluded=new Set(source);
  const excluidas=report.rows.filter(r=>excluded.has(r.rubrica));
  const exportaveis=report.rows.filter(r=>!excluded.has(r.rubrica));
  const totalExport=exportaveis.reduce((sum,r)=>sum+r.liquido,0);
  const totalExcluido=excluidas.reduce((sum,r)=>sum+r.liquido,0);
  if(!Number.isSafeInteger(totalExport) || totalExport+totalExcluido!==report.total)
    throw new Error("Falha na conferência das rubricas: valores não conciliados.");
  return {...report,excludedCodes:[...excluded],excluidas,exportaveis,totalExport,totalExcluido};
}

function parsePdfLines(pages) {
  const reCnpj=/^\s*(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\s+(.+?)\s+([\d.]+)\s+([\d.]+,\d{2})\s*$/;
  const reRub=/^\s*(\d{5})\s+(.+?)\s+([\d.]+)\s+([\d.]+,\d{2})\s*$/;
  const reBank=/^\s*(\d{3})\/([A-Z0-9]+)\/([A-Z0-9]+)\s*(.*?)\s+([\d.]+,\d{2})\s*$/;
  const reStart=/^\s*\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?=\s|$)/;
  const reSource=/L\.[A-Z0-9]+\.[A-Z0-9]+\s*-\s*CONSULTA CONSIGNACAO/i;
  const reTotal=/VALOR\s+L[IÍ]QUIDO[.\s]*:\s*[\d.]+,\d{2}/i;
  const reSeparator=/^\s*[.\-–—]+\s*$/;
  const reSerpro=/^\s*(?:[A-Z]{2}\s+)?([\d.]+,\d{2})\s*$/i;
  const isPageHeader=line=>/^\s*(?:\.?\s*SIAPE\s*-\s*SISTEMA|L\.[A-Z0-9]+\.[A-Z0-9]+\s*-\s*CONSULTA CONSIGNACAO|[ÓO]RG[AÃ]O\s*(?:SOLIC\.)?\s*:|M[EÊ]S\/ANO\s+SOLIC\.|CNPJ\/CPF\s+CONSIGNATARIA|C[ÓO]DIGO\s+RUBRICA|UF\s+DA\s+CONSIGNATARIA|BANCO\/AGENCIA\/C\.CORRENTE)/i.test(line);
  // PDF.js pode dividir linhas quando o arquivo muda de fonte ou de layout.
  // Reconstrua cada campo somente a partir de fragmentos consecutivos, sem
  // saltar valores, apropriar uma linha de outro CNPJ ou alterar dígitos.
  function readWrappedRecord(parts) {
    const patterns=[reCnpj,reRub,reSerpro,reBank];
    const boundary=(line,index)=>reStart.test(line)||reSource.test(line)||reTotal.test(line)||isPageHeader(line)||
      (index===0&&/^\s*\d{5}\s+[A-ZÀ-Ü]/i.test(line))||
      (index<3&&/^\s*\d{3}\s*\//.test(line));
    const results=[];
    function visit(index,start,matches) {
      if(index===patterns.length) {if(start===parts.length)results.push(matches);return;}
      if(start>=parts.length)return;
      let value="";
      for(let end=start;end<parts.length&&end<start+4;end++) {
        if(end>start&&boundary(parts[end],index))break;
        value+=(end===start?"":" ")+parts[end].trim();
        const normalized=index===3?value.replace(/\s*\/\s*/g,"/"):value;
        const match=normalized.match(patterns[index]);
        // Uma segunda quantia nunca pode ser absorvida como parte de nome,
        // descrição de rubrica ou praça bancária.
        const label=match&&(index===0||index===1?match[2]:index===3?match[4]:"");
        if(match&&!/\d[\d.]*,\d{2}/.test(label))visit(index+1,end+1,[...matches,match]);
      }
    }
    visit(0,0,[]);
    // Aceite apenas uma interpretação dos dados. Não escolha arbitrariamente
    // entre partições que produzam valores ou dados bancários diferentes.
    const unique=new Map(results.map(result=>[JSON.stringify(result.map(m=>m.slice(1))),result]));
    return unique.size===1?[...unique.values()][0]:null;
  }
  let total=null,reference="",paymentMonth="",rows=[],reportType=null,activeAuxiliaryIndex=null;
  const auxiliaryTotals=[];
  for(let pi=0;pi<pages.length;pi++) {
    const lines=pages[pi].map(l=>String(l).normalize("NFC")).filter(l=>l.trim());
    // O arquivo pode reunir demonstrativos ZO (total consolidado) e PR
    // (subtotal complementar). O subtotal PR já integra o total ZO.
    // Algumas páginas de continuação não repetem o identificador do relatório.
    const sourceHeader=lines.find(line=>/L\.[A-Z0-9]+\.[A-Z0-9]+\s*-\s*CONSULTA CONSIGNACAO/i.test(line));
    const sourceMatch=sourceHeader?.match(/L\.[A-Z0-9]+\.([A-Z0-9]+)\s*-\s*CONSULTA CONSIGNACAO/i);
    if(sourceMatch) reportType=sourceMatch[1].toUpperCase();
    for (const line of lines) {
      const m=line.match(/VALOR\s+L[IÍ]QUIDO[.\s]*:\s*([\d.]+,\d{2})/i);
      if(m) {
        const n=moneyCents(m[1]);
        if(reportType==="ZO") {
          if(total!==null&&total!==n)throw new Error("Totais gerais divergentes entre demonstrativos ZO do SIAPE.");
          total=n;
          activeAuxiliaryIndex=null;
        } else {
          auxiliaryTotals.push({type:reportType||"NÃO IDENTIFICADO",value:n,page:pi+1});
          // Cada subtotal inicia um novo demonstrativo, mesmo se o código PR se repetir.
          activeAuxiliaryIndex=auxiliaryTotals.length-1;
        }
      }
      const r=line.match(/M[EÊ]S\/ANO\s+SOLIC\.\s*:\s*([A-Z]{3}\d{4})/i);
      if(r&&!reference)reference=r[1];
      const q=line.match(/M[EÊ]S\s+PAGAMENTO\s*:\s*([A-Z]{3}\d{4})/i);
      if(q&&!paymentMonth)paymentMonth=q[1];
    }
    for(let i=0;i<lines.length;i++) {
      if(!reStart.test(lines[i])) continue;
      let h=lines[i].match(reCnpj);
      let r=lines[i+1]?.match(reRub);
      let ser=lines[i+2]?.match(reSerpro);
      let bank=lines[i+3]?.match(reBank);
      if(!(h&&r&&ser&&bank)) {
        const parts=[];
        let atEnd=true;
        for(let j=i;j<lines.length;j++) {
          if(j>i&&(reStart.test(lines[j])||reSource.test(lines[j])||reTotal.test(lines[j])||isPageHeader(lines[j]))){atEnd=false;break;}
          if(!reSeparator.test(lines[j]))parts.push(lines[j]);
          if(parts.length>16){atEnd=false;break;}
        }
        let recovered=readWrappedRecord(parts);
        // Um lançamento pode terminar na próxima página física, mas não se
        // pode atravessar o começo de um demonstrativo ou seu subtotal.
        if(!recovered&&atEnd&&pi+1<pages.length) {
          const next=pages[pi+1].map(l=>String(l).normalize("NFC")).filter(l=>l.trim());
          const id=lines.find(l=>reSource.test(l))?.match(reSource)?.[0].toUpperCase();
          const nextId=next.find(l=>reSource.test(l))?.match(reSource)?.[0].toUpperCase();
          const printedPage=lines.join("\n").match(/P[AÁ]GINA:\s*(\d+)/i);
          const printedNext=next.join("\n").match(/P[AÁ]GINA:\s*(\d+)/i);
          if((!nextId||(id&&nextId===id))&&!next.some(l=>reTotal.test(l))&&
             (!printedPage||!printedNext||Number(printedNext[1])===Number(printedPage[1])+1)) {
            const continuation=[];
            for(const line of next) {
              if(reStart.test(line))break;
              if(!isPageHeader(line)&&!reSeparator.test(line))continuation.push(line);
              if(continuation.length>12)break;
            }
            if(continuation.length&&parts.length+continuation.length<=16)
              recovered=readWrappedRecord([...parts,...continuation]);
          }
        }
        if(!recovered) {
          const fieldsMissing=[!h&&"identificação",!r&&"rubrica",!ser&&"SERPRO",!bank&&"dados bancários"].filter(Boolean).join(", ");
          throw new Error(`Página ${pi+1}: lançamento com CNPJ ${lines[i].trim().slice(0,18)} não pôde ser interpretado (${fieldsMissing}). Revise o formato do PDF; nenhum XML foi gerado.`);
        }
        [h,r,ser,bank]=recovered;
      }
      const [,,empresa,qtdServ,bruto]=h;
      const [ ,rubrica,tipo,qtdLinha,valorLinha]=r;
      const [ ,bco,agenciaOrig,conta,,liquido]=bank;
      if(!/^\d{5}[\dX]$/.test(agenciaOrig))throw new Error(`Página ${pi+1}: agência bancária fora do padrão (${agenciaOrig}).`);
      const row={cnpj:h[1].replace(/\D/g,""),cnpjFmt:h[1],empresa:empresa.trim(),qtdServ:Number(qtdServ.replace(/\./g,"")),
        bruto:moneyCents(bruto),rubrica,tipo:tipo.trim(),qtdLinha:Number(qtdLinha.replace(/\./g,"")),valorLinha:moneyCents(valorLinha),
        serpro:moneyCents(ser[1]),bco,ag:agenciaOrig.slice(1,5),agenciaOrig,conta,liquido:moneyCents(liquido),pagina:pi+1,reportType:reportType||"NÃO IDENTIFICADO",auxiliaryIndex:reportType==="ZO"?null:activeAuxiliaryIndex};
      if(row.bruto-row.serpro!==row.liquido) throw new Error(`Página ${pi+1}, CNPJ ${row.cnpjFmt}: valor líquido não confere com bruto menos SERPRO.`);
      rows.push(row);
    }
  }
  if(total===null) {
    // Permite relatório único que não seja ZO (inclusive arquivos sem cabeçalho).
    if(auxiliaryTotals.length===1) total=auxiliaryTotals[0].value;
    else throw new Error("Não foi possível identificar um único total geral do SIAPE.");
  }
  // Relatórios PR (e outros complementares identificados) devem fechar com
  // os registros que lhes pertencem; nunca somar o subtotal ao total ZO.
  if(auxiliaryTotals.length>0 && auxiliaryTotals.some(t=>t.type!=="NÃO IDENTIFICADO")) {
    const totalsByDemonstrativo=new Map();
    for(const r of rows) {
      if(r.auxiliaryIndex===null)continue;
      totalsByDemonstrativo.set(r.auxiliaryIndex,(totalsByDemonstrativo.get(r.auxiliaryIndex)||0)+r.liquido);
    }
    for(let i=0;i<auxiliaryTotals.length;i++) {
      const subtotal=auxiliaryTotals[i];
      if(subtotal.type==="NÃO IDENTIFICADO")continue;
      const demonstrativoTotal=totalsByDemonstrativo.get(i)||0;
      if(demonstrativoTotal!==subtotal.value)
        throw new Error(`Subtotal do demonstrativo ${subtotal.type} na página ${subtotal.page} não confere: SIAPE ${brl(subtotal.value)}; lançamentos ${brl(demonstrativoTotal)}.`);
    }
  }
  if(!rows.length)throw new Error("Nenhuma consignação foi encontrada no relatório PDF.");
  const soma=rows.reduce((s,r)=>s+r.liquido,0);
  if(!Number.isSafeInteger(soma)||total!==soma) throw new Error(`Conferência bloqueada: total SIAPE ${brl(total)}, registros ${brl(soma)}. Diferença ${brl(soma-total)}.`);
  return applyRubricExclusions({rows,total,soma,reference,paymentMonth,pages:pages.length,auxiliaryTotals});
}

function generateXml(report, fields) {
  if(!report||!report.rows||report.total!==report.soma)throw new Error("O relatório não foi conciliado com o SIAPE.");
  // Recalcula os XMLs a partir da seleção vigente, sem confiar em totais antigos.
  report=applyRubricExclusions(report,report.excludedCodes??DEFAULT_EXCLUDED_RUBRICS);
  const f={...fields};
  if(!/^\d{4}NE\d{6}$/.test(f.ne||""))throw new Error("Número da NE: informe 12 caracteres, por exemplo 2026NE000001.");
  if(!/^\d{1,2}$/.test(f.sb||""))throw new Error("Subelemento: informe 1 ou 2 dígitos.");
  if(!/^\d{1,6}$/.test(f.fl||""))throw new Error("Número da FL: informe até 6 dígitos.");
  if(!/^\d{4}$/.test(f.year||"")||f.ne.slice(0,4)!==f.year)throw new Error("Ano da NE e ano de referência precisam coincidir.");
  if(!/^\d{1,4}$/.test(f.sequenceFl||"")||!/^\d{1,4}$/.test(f.sequenceDed||""))throw new Error("Informe os dois sequenciais de geração (até 4 dígitos).");
  if(!/^\d{11}$/.test(f.cpf||""))throw new Error("CPF do responsável deve ter 11 dígitos.");
  for(const k of ["dueDate","payDate"]) {if(!/^\d{4}-\d{2}-\d{2}$/.test(f[k]||"")||Number.isNaN(new Date(f[k]+"T00:00:00").getTime()))throw new Error(`Data inválida: ${k}.`);}
  if(!/^(0?[1-9]|1[0-2])$/.test(f.mesCC||"")||!/^\d{4}$/.test(f.anoCC||""))throw new Error("Competência do centro de custos inválida.");
  if(!f.observation?.trim()||!f.process?.trim())throw new Error("Preencha a observação e o processo.");
  if(!report.exportaveis.length||report.totalExport<=0)throw new Error("Não há valor positivo a exportar após as exclusões.");
  const date=new Date(),dateIso=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-"),
    dateBR=dateIso.split("-").reverse().join("/");
  const x=escapeXml, val=decimal(report.totalExport);
  const header=(layout,seq)=>`<sb:header><sb:codigoLayout>${layout}</sb:codigoLayout><sb:dataGeracao>${dateBR}</sb:dataGeracao><sb:sequencialGeracao>${x(seq)}</sb:sequencialGeracao><sb:anoReferencia>${x(f.year)}</sb:anoReferencia><sb:ugResponsavel>120052</sb:ugResponsavel><sb:cpfResponsavel>${x(f.cpf)}</sb:cpfResponsavel></sb:header>`;
  const first=`<?xml version="1.0" encoding="UTF-8"?>
<sb:arquivo xmlns:ns2="http://services.docHabil.cpr.siafi.tesouro.fazenda.gov.br/" xmlns:sb="http://www.tesouro.gov.br/siafi/submissao">
${header("DH001",f.sequenceFl)}
<sb:detalhes><sb:detalhe><ns2:CprDhCadastrar>
<codUgEmit>120052</codUgEmit><anoDH>${x(f.year)}</anoDH><codTipoDH>FL</codTipoDH><numDH>${x(f.fl)}</numDH>
<dadosBasicos><dtEmis>${dateIso}</dtEmis><dtVenc>${x(f.dueDate)}</dtVenc><codUgPgto>120052</codUgPgto>
<vlr>${val}</vlr><txtObser>${x(f.observation)}</txtObser><txtProcesso>${x(f.process)}</txtProcesso>
<dtAteste>${x(f.dueDate)}</dtAteste><codCredorDevedor>120052</codCredorDevedor><dtPgtoReceb>${x(f.payDate)}</dtPgtoReceb>
<docOrigem><codIdentEmit>120052</codIdentEmit><dtEmis>${dateIso}</dtEmis><numDocOrigem>DESC.EXT.CV</numDocOrigem><vlr>${val}</vlr></docOrigem></dadosBasicos>
<pco><numSeqItem>1</numSeqItem><codSit>DFL001</codSit><codUgEmpe>120052</codUgEmpe>
<pcoItem><numSeqItem>1</numSeqItem><numEmpe>${x(f.ne)}</numEmpe><codSubItemEmpe>${x(f.sb)}</codSubItemEmpe>
<indrLiquidado>1</indrLiquidado><vlr>${val}</vlr><numClassA>311110100</numClassA></pcoItem></pco>
<centroCusto><numSeqItem>1</numSeqItem><codCentroCusto>310200</codCentroCusto><mesReferencia>${x(String(f.mesCC).padStart(2,"0"))}</mesReferencia>
<anoReferencia>${x(f.anoCC)}</anoReferencia><codUgBenef>120052</codUgBenef><codSIORG>2332</codSIORG>
<relPcoItem><numSeqPai>1</numSeqPai><numSeqItem>1</numSeqItem><vlr>${val}</vlr></relPcoItem></centroCusto>
</ns2:CprDhCadastrar></sb:detalhe></sb:detalhes><sb:trailler><sb:quantidadeDetalhe>1</sb:quantidadeDetalhe></sb:trailler></sb:arquivo>`;
  const details=report.exportaveis.map((r,i)=>{
    let codTipoOB="OBC",contaXml=r.conta,bancoPagador="",txtCit="";
    if(r.cnpj==="00000000000191"){codTipoOB="OBF";contaXml="FOPAG";bancoPagador="<banco>002</banco>";txtCit="<txtCit>120052ECFP310270014</txtCit>";}
    else if(r.cnpj==="00360305000104"){codTipoOB="OBF";contaXml="FOPAG";bancoPagador="<banco>002</banco>";txtCit="<txtCit>120052ECFPC128910</txtCit>";}
    else {contaXml=r.conta;}
    const agencia=(r.bco==="104"&&contaXml==="FOPAG")?"0231":r.ag;
    return `<sb:detalhe><cpr:CprDhAlterarDHIncluirItens>
<codUgEmit>120052</codUgEmit><anoDH>${x(f.year)}</anoDH><codTipoDH>FL</codTipoDH><numDH>${x(f.fl)}</numDH>
<dtEmis>${dateIso}</dtEmis><txtMotivo>${x(f.observation)}</txtMotivo>
<deducao><numSeqItem>${i+1}</numSeqItem><codSit>DOB005</codSit><dtVenc>${x(f.dueDate)}</dtVenc>
<dtPgtoReceb>${x(f.payDate)}</dtPgtoReceb><codUgPgto>120052</codUgPgto><vlr>${decimal(r.liquido)}</vlr>
<txtInscrA>${r.cnpj}</txtInscrA><numClassA>218810199</numClassA><predoc><txtObser>${x(f.observation)}</txtObser>
<predocOB><codTipoOB>${codTipoOB}</codTipoOB><codCredorDevedor>${r.cnpj}</codCredorDevedor>${txtCit}
<numDomiBancFavo><banco>${x(r.bco)}</banco><agencia>${x(agencia)}</agencia><conta>${x(contaXml)}</conta></numDomiBancFavo>
<numDomiBancPgto>${bancoPagador}<conta>UNICA</conta></numDomiBancPgto></predocOB></predoc></deducao>
</cpr:CprDhAlterarDHIncluirItens></sb:detalhe>`;
  }).join("\n");
  const second=`<?xml version="1.0" encoding="UTF-8"?>
<sb:arquivo xmlns:sb="http://www.tesouro.gov.br/siafi/submissao" xmlns:cpr="http://services.docHabil.cpr.siafi.tesouro.fazenda.gov.br/">
${header("DH002",f.sequenceDed)}<sb:detalhes>${details}</sb:detalhes>
<sb:trailler><sb:quantidadeDetalhe>${report.exportaveis.length}</sb:quantidadeDetalhe></sb:trailler></sb:arquivo>`;
  return {fl:first,deducao:second,quantidade:report.exportaveis.length,totalCents:report.totalExport};
}
window.SIAPECIVIL={moneyCents,brl,decimal,escapeXml,linesFromItems,parsePdfLines,generateXml,DEFAULT_EXCLUDED_RUBRICS,summarizeRubrics,applyRubricExclusions};
