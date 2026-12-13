import { createHmac, timingSafeEqual } from 'node:crypto';
// Checkout Pro do Mercado Pago via Orders API (fluxo recomendado).
// Integração bloqueada até credenciais de TESTE e verificação do ciclo de pagamento.
export const mercadoPagoTestStatus=()=>{
 const token=process.env.MERCADO_PAGO_TEST_ACCESS_TOKEN||'';
 const temTeste=Boolean(token);
 const production=process.env.MERCADO_PAGO_ACCESS_TOKEN||'';
 return {
  integracao:'Checkout Pro via API de Preferências',
  ambiente:'preview',
  teste_configurado:temTeste,
  credencial_producao_presente:Boolean(production),
  checkout_habilitado:false,
  webhook_configurado:Boolean(process.env.MP_TEST_WEBHOOK_SECRET),
  webhook_validado:false,
  cobranca_real_habilitada:false
 };
};
export function bodyCheckoutProTeste(pedido){
 if(!pedido||pedido.ambiente!=='preview'||pedido.status!=='TESTE_SEM_COBRANCA')throw Error('Pedido de teste inválido');
 if(pedido.pagamento?.metodo!=='cartao')throw Error('Pagamento de teste não é cartão');
 const centavos=pedido.valores?.total_centavos;
 if(!Number.isSafeInteger(centavos)||centavos<=0)throw Error('Valor do pedido inválido');
 return {
  type:'online',
  processing_mode:'manual',
  external_reference:pedido.numero,
  total_amount:(centavos/100).toFixed(2),
  description:'Pau D’Alho — Torre 3 em 1',
  country_code:'BRA'
 };
}

export async function preferenciaCartaoTeste(pedido,origin){
 if(pedido?.ambiente!=='preview'||pedido.status!=='TESTE_SEM_COBRANCA'||pedido.pagamento?.metodo!=='cartao')throw Error('Pedido de cartão fora de teste.');
 if(!/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin))throw Error('Origem de retorno inválida.');
 const token=process.env.MERCADO_PAGO_TEST_ACCESS_TOKEN||'';
 if(!token.startsWith('APP_USR-')&&!token.startsWith('TEST-'))throw Error('Token de teste do Mercado Pago não identificado.');
 const total=pedido.valores?.total_centavos;
 if(!Number.isSafeInteger(total)||total<=0)throw Error('Total inválido.');
 const secret=Buffer.from(process.env.ME_TOKEN_ENCRYPTION_KEY||'','base64');
 if(secret.length!==32)throw Error('Proteção do retorno indisponível.');
 const exp=String(Math.floor(Date.now()/1000)+604800);
 const hash=createHmac('sha256',secret).update('paudalho-retorno-cartao-v1:'+pedido.numero+':'+exp).digest('hex');
 const retorno=new URL('/api/pedidos/solicitar',origin);
 retorno.searchParams.set('retorno','1');
 retorno.searchParams.set('pedido',pedido.numero);
 retorno.searchParams.set('chave',exp+'.'+hash);
 const url=retorno.toString();
 const payload={
  items:[{id:'torre-3em1',title:'Torre 3 em 1 Pau D’Alho — teste',quantity:1,currency_id:'BRL',unit_price:total/100,description:'Simulação de pedido, frete incluído'}],
  external_reference:pedido.numero,
  payer:{email:pedido.comprador.email},
  back_urls:{success:url,pending:url,failure:url},
  payment_methods:{excluded_payment_types:[{id:'ticket'},{id:'bank_transfer'},{id:'atm'}]},
  metadata:{ambiente:'preview',pedido:pedido.numero}
 };
 const response=await fetch('https://api.mercadopago.com/checkout/preferences',{
  method:'POST',
  headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json','X-Idempotency-Key':'paudalho-preview-'+pedido.numero},
  body:JSON.stringify(payload),
  signal:AbortSignal.timeout(10000),redirect:'error'
 });
 if(!response.ok)throw Error('Não foi possível gerar o checkout de testes ('+response.status+').');
 const data=await response.json();
 const link=data?.sandbox_init_point;
 if(typeof link!=='string'||!/^https:\/\/sandbox\.mercadopago\.(com|com\.br)\//i.test(link))throw Error('Mercado Pago não devolveu um link sandbox seguro.');
 return {preferencia_id:String(data.id||''),sandbox_url:link};
}

export async function consultarPagamentoTeste(id){
 if(typeof id!=='string'||!/^\d{6,22}$/.test(id))throw Error('Identificador do pagamento inválido.');
 const token=process.env.MERCADO_PAGO_TEST_ACCESS_TOKEN||'';
 if(!token)throw Error('Credencial de teste indisponível.');
 const response=await fetch('https://api.mercadopago.com/v1/payments/'+id,{
  headers:{Authorization:'Bearer '+token,Accept:'application/json'},
  signal:AbortSignal.timeout(10000),redirect:'error'
 });
 if(!response.ok)throw Error('Consulta ao Mercado Pago indisponível ('+response.status+').');
 const p=await response.json();
 if(String(p.id)!==id)throw Error('ID da consulta divergente.');
 // Checkout Pro com contas de teste pode retornar live_mode=true.
 // Não usar esse campo isoladamente para decidir se uma operação pertence à Preview.
 const meta=p.metadata||{};
 if(meta.ambiente!=='preview'||meta.pedido!==p.external_reference)throw Error('Pagamento sem identificação verificável do pedido de teste.');
 // Confirma a identidade do vendedor por meio da credencial de teste, sem revelar tokens.
 const titular=await fetch('https://api.mercadopago.com/users/me',{
  headers:{Authorization:'Bearer '+token,Accept:'application/json'},
  signal:AbortSignal.timeout(10000),redirect:'error'
 });
 if(!titular.ok)throw Error('Não foi possível identificar o vendedor de teste.');
 const vendedor=await titular.json();
 if(!Number.isSafeInteger(Number(vendedor.id))||String(vendedor.id)!==String(p.collector_id))throw Error('A operação não pertence ao vendedor configurado para testes.');
 if(p.currency_id!=='BRL'||!['credit_card','debit_card'].includes(p.payment_type_id))throw Error('Pagamento não corresponde a cartão BRL.');
 if(typeof p.external_reference!=='string'||!/^TESTE-\d{8}-[A-F0-9]{10}$/.test(p.external_reference))throw Error('Pagamento sem pedido de teste relacionado.');
 if(!Number.isFinite(p.transaction_amount))throw Error('Valor do pagamento inválido.');
 return {
  id:String(p.id),pedido:p.external_reference,status:String(p.status||''),
  valor_centavos:Math.round(p.transaction_amount*100),
  moeda:p.currency_id,ambiente:'preview',vendedor_verificado:true
 };
}

export function validarWebhookTeste(headers,query,body){
 const secret=process.env.MP_TEST_WEBHOOK_SECRET||'';
 if(secret.length<16)return false;
 const valorId=query?.['data.id']??body?.data?.id;
 const id=typeof valorId==='string'||typeof valorId==='number'?String(valorId):'';
 const requestId=typeof headers?.['x-request-id']==='string'?headers['x-request-id']:'';
 const signature=typeof headers?.['x-signature']==='string'?headers['x-signature']:'';
 if(!/^\d{6,22}$/.test(id)||!requestId||requestId.length>180||!signature)return false;
 const parts=Object.fromEntries(signature.split(',').map(part=>part.trim().split('=',2)));
 const ts=parts.ts||'',hash=parts.v1||'';
 if(!/^\d{10,13}$/.test(ts)||!/^[0-9a-f]{64}$/i.test(hash))return false;
 const timestamp=Number(ts.length===13?Number(ts)/1000:ts);
 if(!Number.isFinite(timestamp)||Math.abs(Date.now()/1000-timestamp)>300)return false;
 const manifest='id:'+id.toLowerCase()+';request-id:'+requestId+';ts:'+ts+';';
 const digest=createHmac('sha256',secret).update(manifest).digest();
 const supplied=Buffer.from(hash,'hex');
 return supplied.length===digest.length&&timingSafeEqual(supplied,digest);
}
