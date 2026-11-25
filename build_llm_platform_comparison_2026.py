import json
from pathlib import Path
from datetime import date
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'llm_platform_research_2026.json'
OUT = ROOT / '大模型聚合平台对比_2026-11-16.xlsx'
data = json.loads(DATA.read_text(encoding='utf-8'))
order = ['OpenRouter','Requesty','Vercel AI Gateway','Eden AI','Portkey / Prisma AIRS AI Gateway','302.AI','AIHubMix','DMXAPI','SiliconFlow CN（硅基流动国内站）','SiliconFlow COM（国际站）','Together AI','Fireworks AI','Novita AI','Replicate']
platforms = sorted(data['platforms'], key=lambda p: order.index(p['name']))
assert len(platforms) == 14
wb = Workbook()
wb.remove(wb.active)
navy = '17365D'
blue = 'E8F0FA'
gray = '586574'
amber = 'FFF2CC'

sources = []
source_ids = {}
for p in platforms:
    for url in p['sources']:
        if url not in source_ids:
            source_ids[url] = f'S{len(source_ids)+1:02d}'
            sources.append((source_ids[url], p['name'], url))

def sheet(title, headers, rows, widths):
    ws = wb.create_sheet(title)
    ws.append(headers)
    for row in rows:
        ws.append(row)
    ws.freeze_panes = 'C2' if len(headers)>5 else 'A2'
    ws.sheet_view.zoomScale = 85
    ws.auto_filter.ref = ws.dimensions
    for c in ws[1]:
        c.font = Font(name='Aptos', bold=True, color='FFFFFF', size=11)
        c.fill = PatternFill('solid', fgColor=navy)
        c.alignment = Alignment(vertical='center', wrap_text=True)
    ws.row_dimensions[1].height = 34
    for row in ws.iter_rows(min_row=2):
        max_len = 0
        for c in row:
            c.font = Font(name='Aptos', size=10, color='172B4D')
            c.alignment = Alignment(vertical='top', wrap_text=True)
            if isinstance(c.value, str):
                max_len = max(max_len, len(c.value))
                if c.value.startswith('https://'):
                    c.hyperlink = c.value
                    c.font = Font(name='Aptos', size=10, color='0563C1', underline='single')
                if c.value in ('未核实', '官方未列明'):
                    c.fill = PatternFill('solid', fgColor=amber)
        ws.row_dimensions[row[0].row].height = min(160, max(42, 18 * (1 + max_len//22)))
    for i,w in enumerate(widths,1):
        ws.column_dimensions[get_column_letter(i)].width = w
    if rows:
        tab = Table(displayName=f'Table{len(wb.worksheets)}', ref=ws.dimensions)
        tab.tableStyleInfo = TableStyleInfo(name='TableStyleMedium2', showRowStripes=True, showColumnStripes=False)
        ws.add_table(tab)
    ws.print_options.horizontalCentered = True
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.paperSize = ws.PAPERSIZE_A3
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_title_rows = '1:1'
    ws.oddFooter.center.text = '2026大模型API平台对比 | 官方公开资料核查，非压测排名'
    ws.oddFooter.right.text = '第 &P 页'
    return ws

readme_rows = [
    ('核查日期', date(2026,11,16)),
    ('范围', data['scope']),
    ('平台数量', len(platforms)),
    ('主要筛选目标', '统一API/托管推理：费用、稳定性依据、支付方式；纯聊天订阅不在主表。'),
    ('类型必须区分', '多模型市场/代理：聚合上游；托管推理：平台运行开放模型；企业网关：主要BYOK治理。不能用同一平台费横比全部类型。'),
    ('费用口径', '标价/平台费/充值手续费/缓存读写/推理输出/搜索工具/区域溢价/专用容量/税费汇差分开；最低充值不等于订阅月费。'),
    ('稳定性口径', '只列官方回退、限流、容量承诺与SLA。没有同口径长期压测，不提供主观星级或2026全年uptime排行榜。'),
    ('SLA不是实测', '承诺的覆盖范围、计量方式、例外、赔偿和套餐需看合同；网关uptime不等于上游每次请求成功。'),
    ('支付口径', '“未核实”不是“不支持”；Stripe是支付服务商，不代表商家已开放所有钱包；CNY结算不等于支持支付宝/微信。'),
    ('中国用户', '钱包可付款不等于账号地区符合条款；卡组织支持不保证中国发行卡成功；中国大陆网络与跨境合规需单独评估。'),
    ('CN与COM', '硅基流动国内与国际站的地区、账号、余额和支付规则不能混用；国际站条款不面向中国大陆用户。'),
    ('证据覆盖程度', '“充分/较充分/部分”仅描述本次公开文档核验程度，不是平台信誉/实际稳定性评分。'),
    ('未知项处理', '未登录控制台、未实付充值、未测试退款、未实际调用模型；动态页面与未公开规则保留未知。'),
    ('价格示例', '单独工作表仅列实际取得的同名模型价，不将不同模型、不同地区或不同服务等级当同价比较。'),
    ('采购建议', '个人先充最小可用额度；生产至少两条独立上游、超时退避、余额预警、模型版本固定和数据保留约束。'),
    ('不纳入', '未逐项核查Poe等聊天订阅、AWS/Azure/Vertex等云目录以及全网小型中转站；本表不是全网穷尽。'),
    ('推荐：广覆盖且可支付宝', '优先试OpenRouter，核对账户适用地区、支付最终报价和模型供应商。'),
    ('推荐：国内开放模型与本地支付', '优先对比SiliconFlow CN具体模型报价与配额，不与其COM站混用。'),
    ('推荐：企业多供应商治理', '优先评估Portkey/Requesty/Vercel的路由、审计和预算；模型费与治理套餐分别核算。'),
    ('推荐：开放模型高负载', '对比Together与Fireworks的实际模型质量、TTFT/TPOT和容量合同，不只看token单价。'),
]
ws = sheet('阅读说明', ['项目','说明'], readme_rows, [27,130])
ws['B2'].number_format = 'yyyy-mm-dd'

summary_rows=[]
for p in platforms:
    summary_rows.append([p['name'],p['type'],p['billing'],p['minimum'],p['reliability'],p['sla'],p['byok'],p['fit'],p['risk'],p['evidence'],' / '.join(source_ids[u] for u in p['sources']),date(2026,11,16)])
sheet('平台总览', ['平台','类别','费用与附加费','充值/试用门槛','稳定性依据（非实测）','SLA覆盖','BYOK','适用场景','主要注意事项','本次证据覆盖','来源编号','核查日期'], summary_rows,[25,22,59,42,60,38,46,36,60,39,25,15])
for row in wb['平台总览'].iter_rows(min_row=2,min_col=12,max_col=12):
    row[0].number_format='yyyy-mm-dd'

payment_rows=[]
for p in platforms:
    payment_rows.append([p['name'],p['alipay'],p['wechat'],p['cards'],p['bank'],p['payment'],p['minimum'],p['refund'],' / '.join(source_ids[u] for u in p['sources'])])
sheet('支付与余额规则',['平台','支付宝','微信支付','银行卡/卡组织','银行转账/企业账单','官方支付说明与边界','门槛（勿混同自动充值）','余额有效期/退款','来源编号'],payment_rows,[25,23,23,40,43,63,53,64,30])

price_sources = {
    'Together AI':'https://docs.together.ai/docs/serverless/models.md',
    'Fireworks AI':'https://docs.fireworks.ai/serverless/pricing.md',
    'SiliconFlow CN':'https://www.siliconflow.cn/pricing',
}
price_rows=[]
for plat,tier,currency,inp,cache,out,note in [
    ('Together AI','标准、非US-only','USD',0.30,0.006,1.20,'模型ID deepseek-ai/DeepSeek-V4.1-Flash；文档标FP8。'),
    ('Fireworks AI','Standard、非US-only','USD',0.30,0.006,1.20,'模型 deepseek-v4p1-flash；供应商实现与量化需另核实。'),
    ('Fireworks AI','Priority、非US-only','USD',0.375,0.0075,1.50,'优先级不同，不代表与Standard同SLA。'),
    ('SiliconFlow CN','官网时段0–2/8–24','CNY',2.00,0.04,8.00,'官网未在所见正文明确时区；不同币种不做未经说明的汇率折算；不代表其他平台同部署。'),
    ('SiliconFlow CN','官网时段2–8','CNY',1.00,0.02,4.00,'同一批用量假设均在该时段发生；页面时区未核实，勿把优惠时段价推广全天。'),
]:
    cost_zero=10*inp+2*out
    cost_cache=2*inp+8*cache+2*out
    price_rows.append([plat,'DeepSeek V4.1 Flash',tier,currency+'/百万token',inp,cache,out,cost_zero,cost_cache,note,source_ids[price_sources[plat]]])
ws=sheet('同名模型价格示例',['平台','模型','服务等级/地区','报价单位','输入价','缓存输入价','输出价','10M输入+2M输出：无缓存（原币）','同量：80%输入缓存（原币）','比较边界','来源编号'],price_rows,[24,27,30,23,16,18,16,33,33,69,18])
for row in ws.iter_rows(min_row=2,min_col=5,max_col=9):
    for c in row:c.number_format='0.000000'
ws.append(['注','仅token费用，不含搜索、文件/图像解析、税、支付手续费、汇率；推理token若计入输出需含在2M内。缓存命中仅作假设，非命中保证。'])

fee_rows=[
    ['OpenRouter','常规充值',10,0.055,0.80,0.80,10.80,'8.00%','MIN手续费导致小额充值费率高；模型推理按上游价。','https://openrouter.ai/docs/faq.md'],
    ['OpenRouter','常规充值',100,0.055,0.80,5.50,105.50,'5.50%','假设买入100美元可用余额，不含税与汇差。','https://openrouter.ai/docs/faq.md'],
    ['OpenRouter','USDC充值',100,0.05,0,5,105,'5.00%','不含链上成本；crypto不退款。','https://openrouter.ai/docs/faq.md'],
    ['Requesty','充值加5%',100,0.05,0,5,105,'5.00%','以官方账单示例为准；不能把官网markup和充值费无依据重复算成10%。','https://docs.requesty.ai/features/billing.md'],
    ['通用','成功请求成本',None,None,None,None,None,None,'若单次成本c、成功率s，独立重试且每次都收费的简化期望成本约c/s；实际失败收费政策不同，不是平台实测。',None],
]
ws=sheet('手续费与成本口径',['平台','情景','希望到账USD','费率','最低费USD','估算手续费USD','估算支付USD','相对到账费率','假设/警示','来源URL'],fee_rows,[22,24,20,16,18,22,22,20,92,65])
for row in ws.iter_rows(min_row=2,max_row=5):
    for col in (3,5,6,7):row[col-1].number_format='0.00'
    row[3].number_format='0.0%'

source_rows=[]
for sid,owner,url in sources:
    relevant=[p['name'] for p in platforms if url in p['sources']]
    source_rows.append([sid,' / '.join(relevant),url,date(2026,11,16),'官方页面；公开网页核验，未登录/未支付/未压测'])
ws=sheet('官方来源索引',['编号','对应平台','官方URL（可点击）','核查日期','证据说明'],source_rows,[14,32,115,17,65])
for row in ws.iter_rows(min_row=2,min_col=4,max_col=4):row[0].number_format='yyyy-mm-dd'

check_rows=[
    ('费用','固定同一模型版本/地区/量化/上下文档位','分别记录输入、输出、推理、缓存、工具调用单价；不要只比最低输入价。'),
    ('费用','记录一次真实账单','充值前后余额、实扣本币、手续费、赠金是否可用、invoice税费、汇率。'),
    ('费用','核实失败与重试收费','401/429/5xx、超时、流中断、工具解析失败是否扣费；回退是否产生重复成本。'),
    ('支付','使用最小额度验证','钱包与发卡行实际通过率、到账时延、能否关闭自动充值。勿用他人账户或规避风控。'),
    ('支付','核实退款/过期','是否只退未用余额、时限、平台费/赠金不可退、crypto不可退、账户注销影响。'),
    ('稳定性','从实际部署地区连续观测','建议7–14天、多时段；分别测试首包TTFT、输出TPOT、成功率、P95/P99、流式断流。'),
    ('稳定性','定义测试负载','相同提示、输入长度、输出上限、并发和缓存条件；区分429配额、5xx服务失败与账单停用。'),
    ('稳定性','至少两条独立供给路径','两个聚合站若最终同上游并不独立；模型更换回退需质量验证和用户允许。'),
    ('稳定性','测试核心功能','工具调用JSON、reasoning、图片/文件输入、流式事件、上下文窗口和错误码。兼容OpenAI不代表完整兼容。'),
    ('合规','核对实体/地区/授权和数据路径','供应商身份、地区允许范围、数据处理协议、数据留存、训练使用、日志、企业发票与DPA。'),
    ('合规','不以低价证明渠道质量','问清是否官方API/云平台/自托管模型；无法核实则标未知，敏感数据不先上传。'),
    ('合同','要求可执行SLA','月度成功率还是uptime、容量范围、延迟阈值、例外条款、报障和赔付时限。'),
]
sheet('采购验证清单',['维度','核验动作','验收要点'],check_rows,[19,47,120])
wb.properties.title='2026大模型聚合平台对比：费用、稳定性、支付方式'
wb.properties.subject='2026-11-16官方公开资料核查'
wb.properties.creator='Research assistant'
wb.properties.description='非全网穷尽；非2026全年压测排名；支付与费率以下单/合同为准。'
wb.save(OUT)

# Reopen and check structure, types, hyperlinks, row coverage and illustrative arithmetic.
check=load_workbook(OUT,data_only=False)
expected=['阅读说明','平台总览','支付与余额规则','同名模型价格示例','手续费与成本口径','官方来源索引','采购验证清单']
assert check.sheetnames==expected
assert check['平台总览'].max_row==len(platforms)+1
assert check['支付与余额规则'].max_row==len(platforms)+1
assert len({p['name'] for p in platforms})==len(platforms)
assert check['平台总览']['L2'].is_date
assert abs(check['同名模型价格示例']['H2'].value-5.4)<1e-9
assert abs(check['同名模型价格示例']['I2'].value-3.048)<1e-9
assert abs(check['同名模型价格示例']['H4'].value-6.75)<1e-9
assert check['手续费与成本口径']['G2'].value==10.8
assert check['官方来源索引']['C2'].hyperlink
assert all(p['sources'] for p in platforms)
assert all(check[t].freeze_panes for t in expected)
assert OUT.stat().st_size>12000
print(json.dumps({'file':str(OUT),'platforms':len(platforms),'sources':len(sources),'sheets':check.sheetnames,'bytes':OUT.stat().st_size,'checks':'passed'},ensure_ascii=False))
