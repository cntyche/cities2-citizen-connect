export const fieldLabels = {
  population: '常住人口', money: '城市资金', income: '预算总收入', expense: '预算总支出', budgetBalance: '预算差额', budgetTaxIncome: '税收总额',
  residentialDemand: '住宅需求', commercialDemand: '商业需求', industrialDemand: '工业需求', officeDemand: '办公需求',
  health: '健康', wellbeing: '身心状态', happiness: '幸福度', ageGroup: '年龄组', educationLevel: '教育等级',
  incomeRaw: '收入（原始值）', profit: '利润（统计值）', worth: '资产（统计值）', wagePaid: '工资支出', rentPaid: '租金支出', taxPaid: '税费',
  customers: '客户数量', employeeCount: '雇员数量', rent: '租金', tenantCount: '住户数量', renterCount: '租户记录数', propertyCount: '物业数量',
  resourcesRaw: '家庭资源（原始值）', consumptionPerDayRaw: '家庭每日消费（原始值）', commuteRaw: '通勤指标（原始值）', companyType: '经营类型',
  useType: '建筑用途', shift: '工作班次', schoolLevel: '学校等级', conditions: '建筑状态', issueCount: '状态问题数', flags: '游戏状态标记',
  waitingPassengers: '候车人数', waitingTimeRaw: '平均候车时间（原始值）', durationRaw: '行程时长（原始值）', distanceRaw: '线路距离（原始值）',
  areaRaw: '区域面积（原始值）', segmentCount: '道路分段数', position: '地图位置', landValue: '地价', trafficRaw: '道路交通流量（原始值）',
  householdId: '所属家庭', homeBuildingId: '居住建筑', homeDistrictId: '居住行政区', currentBuildingId: '当前活动地点', workplaceId: '工作单位',
  workBuildingId: '工作建筑', workDistrictId: '工作行政区', schoolId: '学校', propertyId: '租赁物业', districtId: '行政区',
  memberIds: '家庭成员', tenantIds: '已发现住户', tenantListPartial: '住户列表覆盖', relationsComplete: '关系采集状态',
  tenancyComplete: '住户采集状态', tenantsObservedFrame: '住户观测帧', tenantsScanStartFrame: '住户扫描起始帧',
  period: '统计周期', unit: '数值单位', observedFrame: '观测帧', gameDate: '游戏日期', gameTime: '游戏时间',
  evidenceIds: '证据数量', land_valueCoverage: '地价覆盖', ground_pollutionCoverage: '地面污染覆盖', air_pollutionCoverage: '空气污染覆盖', noise_pollutionCoverage: '噪声污染覆盖',
  frame: '观测帧', resolution: '源网格分辨率', stride: '采样步长', method: '计算方式', samples: '源格点数', value: '数值'
};

Object.assign(fieldLabels, {
  'electricity.batteryCapacity':'储能容量','electricity.batteryCharge':'当前储能','electricity.consumption':'用电需求','electricity.fulfilledConsumption':'已供电量','electricity.production':'发电量',
  'housing.askingRent':'最低挂牌租金','housing.free':'空置住宅','housing.total':'住宅总量','housing.freeByDimension':'分组空置住宅','housing.totalByDimension':'分组住宅总量',
  'loan.creditworthiness':'可贷款额度','loan.m_Amount':'贷款余额','loan.m_DailyInterestRate':'每日贷款利率','loan.m_DailyPayment':'每日还款',
  'population.AdultCount':'成年人口','population.AverageCitizenHappiness':'平均幸福度','population.AverageCitizenHealth':'平均健康度','population.ChildrenCount':'儿童人口',
  'population.CityWorkerCount':'城市就业人数','population.CommuterHouseholdCount':'通勤家庭','population.DeadCitizenCount':'去世市民','population.EducatedCount':'受过教育人口',
  'population.HighlyEducatedCount':'高等教育人口','population.HomelessCitizenCount':'无家可归人口','population.HomelessHouseholdCount':'无家可归家庭','population.HomelessnessRate':'无家可归比例',
  'population.MovedInCitizenCount':'已迁入人口','population.MovedInHouseholdCount':'已迁入家庭','population.MovingAwayHouseholdCount':'迁出中的家庭','population.MovingInCitizenCount':'迁入中的人口',
  'population.MovingInHouseholdCount':'迁入中的家庭','population.PoorlyEducatedCount':'低教育程度人口','population.SeniorCount':'老年人口','population.StudentCount':'在校人数',
  'population.TeenCount':'青少年人口','population.TouristCitizenCount':'游客人数','population.UneducatedCount':'未受教育人口','population.UnemploymentRate':'失业比例',
  'population.WellEducatedCount':'良好教育人口','population.WorkableCitizenCount':'劳动年龄人口','tax.residential':'住宅税率',
  'traffic.cityAverageTrafficFlow':'平均交通流量','traffic.cityAverageTrafficVolume':'平均交通量','water.freshCapacity':'供水能力','water.freshConsumption':'用水需求',
  'water.fulfilledFreshConsumption':'已满足用水','water.fulfilledSewageConsumption':'已处理污水','water.sewageCapacity':'污水处理能力','water.sewageConsumption':'污水产生量',
  'weather.precipitation':'降水量','weather.temperature':'气温',
  'statistic.Age':'年龄统计','statistic.CityServiceMaxWorkers':'公共服务岗位总数','statistic.CityServiceWorkers':'公共服务员工数',
  'statistic.CommercialTaxableIncome':'商业应税收入','statistic.EducationCount':'教育程度人数','statistic.Expense':'支出统计','statistic.Income':'收入统计',
  'statistic.IndustrialTaxableIncome':'工业应税收入','statistic.MovedAwayReason':'迁出原因统计','statistic.OfficeCount':'办公企业数','statistic.OfficeMaxWorkers':'办公岗位数',
  'statistic.OfficeTaxableIncome':'办公应税收入','statistic.OfficeWealth':'办公资产','statistic.OfficeWorkers':'办公员工数',
  'statistic.PassengerCountAirplane':'航空客流','statistic.PassengerCountBus':'公交客流','statistic.PassengerCountFerry':'渡轮客流','statistic.PassengerCountShip':'客船客流',
  'statistic.PassengerCountSubway':'地铁客流','statistic.PassengerCountTaxi':'出租车客流','statistic.PassengerCountTrain':'铁路客流','statistic.PassengerCountTram':'有轨电车客流',
  'statistic.ProcessingCount':'加工企业数','statistic.ProcessingMaxWorkers':'加工岗位数','statistic.ProcessingWealth':'加工企业资产','statistic.ProcessingWorkers':'加工员工数',
  'statistic.ResidentialTaxableIncome':'居民应税收入','statistic.ServiceCount':'服务企业数','statistic.ServiceMaxWorkers':'服务岗位数','statistic.ServiceWealth':'服务企业资产','statistic.ServiceWorkers':'服务员工数','statistic.Trade':'贸易统计',
  'budget.income':'预算收入','budget.expense':'预算支出', companyCount:'经营主体数量',companyProfit:'经营利润',pollution:'地面污染',service:'已观测公共服务建筑',
  'company.count':'经营主体数','company.income':'经营总收入','company.profit':'经营总利润','company.worth':'经营资产','company.wagePaid':'经营工资','company.rentPaid':'经营租金','company.taxPaid':'经营税费','company.customers':'客户数','company.employeeCount':'雇员数',
  resourceCost:'原料成本',healthFlags:'健康状态',dead:'是否去世',geometryPartial:'道路形状覆盖',landValueMethod:'地价计算方式',trafficMethod:'交通统计方式',trafficSegmentCount:'交通采样路段数',
  passengers:'在途乘客',ticketPriceRaw:'票价（原始值）',vehicleIntervalRaw:'发车间隔（原始值）',lineFlags:'线路状态',passengerMethod:'客流口径',sampledVehicleCount:'已采样车辆',routeVehicleCount:'线路车辆数',
  coverage:'采样范围',observed:'已观测数量',total:'总量',processed:'已读取数量',complete:'是否收齐',domain:'采集领域',updatedAt:'更新时间',cells:'有效格点',scope:'范围',
  availability:'数据状态',quality:'数据质量',reason:'说明',method:'计算方式',frames:'观测帧范围',frameStart:'起始帧',frameEnd:'结束帧',observedHours:'已观测小时',expectedHours:'应有小时',missingHours:'缺失小时',sampleCount:'样本数量',
  first:'期初值',last:'期末值',change:'期间变化',weightedMean:'时间加权均值',semantic:'统计口径',claims:'事实陈述',hypotheses:'候选解释',facts:'来源事实',visibility:'可见范围',text:'说明',label:'名称',support:'支持程度',
  kind:'对象类型',status:'状态',name:'名称',nameAtCapture:'观测时名称',displayName:'显示名称',customName:'自定义名称',nameSource:'名称来源',address:'道路门牌',roadName:'道路名称',streetNumber:'门牌号',
  sourceKind:'内容来源',rawText:'游戏原文',textStatus:'原文解析状态',senderName:'作者',senderKind:'作者类型',createdFrame:'创建帧',detectedFrame:'发现帧',likes:'点赞',game_date:'模拟日',game_time:'游戏时刻',
  contextTiming:'证据时间口径',cityFrameGap:'城市数据帧差',authorFrameGap:'作者数据帧差',missing:'缺少的证据',observedGameTime:'观测时刻',data:'观测数据',snapshot:'档案快照',relations:'关联关系',
  budget_window:'预算统计窗口',readMs:'读取耗时',jobWaitMs:'同步等待',serializeMs:'序列化耗时',networkMs:'网络耗时',queueParts:'待发送批次',queueBytesBudget:'队列内存预算',droppedCount:'丢弃数量',readFailures:'读取失败',pendingScans:'待处理扫描',lastError:'最近错误',simulationFrame:'模拟帧',frameTimeRaw:'模拟帧原始位置',measured_at:'测量时间',
  received:'已收分块',part_count:'总分块',captures:'批次数',bytes:'载荷字节',attempts:'尝试次数',error:'错误',type:'任务类型',next_attempt_at:'下次尝试时间',
  backendOnline:'后端在线',collectorOnline:'采集器在线',gameLoaded:'已加载城市',paused:'游戏暂停',lastHeartbeat:'最近心跳',lastBusinessData:'最近业务数据',dataFreshness:'数据时效',aiConfigured:'模型已配置',identityStatus:'存档识别方式',
  requested:'目标候选数',selected:'有效候选数',missingReason:'候选不足原因',stance:'观点倾向',observedFrameStart:'首个观测帧',currentName:'当前名称',
  closed:'模拟日已闭合',aggregateVersion:'汇总版本',company:'经营主体',building:'建筑',citizen:'市民',household:'家庭',district:'行政区',road:'道路',tenancy:'住户与租金',transport:'公共交通',
  grid:'环境格网',city:'城市指标',entity_directory:'基础目录',events:'城市事件',names:'名称',read_response:'按需刷新'
});
Object.assign(fieldLabels,{footprint:'建筑轮廓',useTypes:'建筑用途分类',calendar:'游戏日历',year:'年份',month:'月份',simulationDay:'模拟日序号',daysPerYear:'每模拟年的天数'});
Object.assign(fieldLabels,{sampling:'抽样来源',policy:'抽样规则版本',groupKind:'抽样分层',probability:'实际入样概率',target:'目标户数',populationHouseholds:'候选家庭数',selectedHouseholds:'抽中家庭数',samplePopulation:'样本市民数',sampleHouseholds:'样本家庭数',weightedHealth:'加权样本健康均值',weightedHouseholdIncome:'加权样本家庭收入',observedBuildingRent:'已观测建筑租金合计',rentBuildings:'完整租金建筑数',tenantDetailsScope:'住户详情范围',memberCount:'实际成员数',household_sample:'家庭抽样及成员'});
Object.assign(fieldLabels,{residentialHouseholdCount:'居住家庭数',detailedHouseholds:'有详细档案的样本家庭数',detailedCitizens:'有详细档案的样本市民数'});

const parameters = {TaxResidential:'住宅税',TaxCommercial:'商业税',TaxIndustrial:'工业税',TaxOffice:'办公税',FeeHealthcare:'医疗收费',FeeElectricity:'电费',GovernmentSubsidy:'政府补助',FeeEducation:'教育收费',ExportElectricity:'电力出口',ExportWater:'供水出口',FeeParking:'停车收费',FeePublicTransport:'公共交通收费',FeeGarbage:'垃圾处理费',FeeWater:'水费',SubsidyResidential:'住宅补贴',SubsidyCommercial:'商业补贴',SubsidyIndustrial:'工业补贴',SubsidyOffice:'办公补贴',LoanInterest:'贷款利息',ImportElectricity:'进口电力',ImportWater:'进口用水',ExportSewage:'污水出口',ServiceUpkeep:'公共服务维护',ImportPoliceService:'外购警务',ImportAmbulanceService:'外购急救',ImportHearseService:'外购殡葬',ImportFireEngineService:'外购消防',ImportGarbageService:'外购垃圾处理',MapTileUpkeep:'地图地块维护'};

const words = {
  population: '人口', money: '资金', income: '收入', expense: '支出', budget: '预算', balance: '差额', tax: '税收', demand: '需求',
  residential: '住宅', commercial: '商业', industrial: '工业', office: '办公', statistic: '统计', city: '城市', service: '公共服务',
  count: '数量', average: '平均', citizen: '市民', household: '家庭', company: '经营主体', building: '建筑', road: '道路', district: '行政区',
  health: '健康', wellbeing: '身心状态', happiness: '幸福', education: '教育', level: '等级', age: '年龄', worker: '工作人口',
  customers: '客户', employee: '雇员', employees: '雇员', profit: '利润', worth: '资产', wage: '工资', rent: '租金', resource: '资源',
  consumption: '消费', traffic: '交通', flow: '流量', volume: '车流量', electricity: '电力', water: '用水', weather: '天气', temperature: '温度',
  precipitation: '降水', housing: '住房', free: '空置', total: '总量', asking: '挂牌', loan: '贷款', creditworthiness: '信用额度',
  daily: '每日', payment: '还款', interest: '利率', production: '产量', capacity: '容量', charge: '电量', fulfilled: '已满足',
  pollution: '污染', ground: '地面', air: '空气', noise: '噪声', land: '土地', value: '价值', passenger: '乘客', passengers: '乘客',
  waiting: '候车', time: '时间', duration: '时长', distance: '距离', route: '线路', area: '面积', pressure: '压力', participation: '参与度',
  raw: '原始值', by: '按', dimension: '维度', type: '类型', max: '上限', workers: '工作人数', trade: '贸易', ageGroup: '年龄组',
  moved: '迁移', away: '离开', in: '迁入', out: '迁出', reason: '原因', dead: '去世', homeless: '无家可归', unemployment: '失业',
  educated: '受教育', workable: '劳动年龄', tourist: '游客', current: '当前', source: '来源', event: '事件', journal: '城市日志', accident: '事故',
  chirp: '微谈', map: '地图', grid: '格网', coverage: '覆盖', fixed: '固定', cell: '格点', center: '中心', geometry: '形状',
  segment: '分段', flags: '状态标记', conditions: '状态', issue: '问题', brand: '品牌', name: '名称', address: '地址', districtId: '行政区'
};

const enumLabels = {
  available: '有效观测', missing: '尚无数据', partial: '部分覆盖', unsupported: '数据源不支持', stale: '历史缓存', invalid: '数据无效',
  current: '当前值', point: '时点值', daily: '日统计', rate: '速率', cumulative: '累计值', unknown: '统计周期待确认',
  game_raw: '游戏原始值', game_money: '游戏货币', citizens: '人', properties: '套物业', unverified_dimension: '单位待确认', unverified_ratio: '比例待确认',
  game_percent: '游戏百分比', game_temperature: '游戏温度', Money: '货币原始值', None: '无单位',
  residential: '住宅', commercial: '商业', industrial: '工业', office: '办公', processing: '加工', extractor: '采掘', service: '公共服务', company: '经营主体',
  Adult: '成年人', Child: '儿童', Teen: '青少年', Senior: '老年人', Day: '白班', Night: '夜班',
  observed: '已观测', dead: '已去世', true: '是', false: '否',
  game_chirp: '游戏微谈', game_event: '游戏事件', metric_change: '统计变化', ambient: '日常演绎', journal: '城市日志',
  custom: '自定义名称', localized: '游戏本地化名称', formatted: '格式化名称', fallback: '备用名称', unresolved: '名称待解析'
};
Object.assign(enumLabels, {
  budget_window:'预算统计窗口',Evening:'晚班',Teenager:'青少年',Elderly:'老年人',fixed_base_100:'基期为100的指数',unverified_company_window:'企业统计周期待确认',
  related_identity:'关联对象，详细资料待分批采集',fixed_grid_cell_centres_in_boundary:'行政区内固定格点均值',road_segment_length_weighted:'按路段长度加权',observed_road_segments_flow_duration_raw_sum:'已观测路段交通时长合计',fixed_cell_area_mean:'固定面积格点均值',currently_onboard_observed_route_vehicles:'已采样车辆上的在途乘客',
  observed_objects:'已观测对象',complete_scan:'全域扫描已收齐',nearest_observation:'最近有效观测',after_event_identity_only:'事件后确认的身份',at_detection:'发现时观测',resolved:'原文已解析',
  on_fire:'起火',flooded:'被淹',abandoned:'废弃',Male:'男性',MovedIn:'已迁入',MovingIn:'迁入中',MovingAway:'迁出中',Commuter:'通勤家庭',Tourist:'游客',ValidCitizen:'有效市民',
  support:'赞同',question:'质疑',experience:'个人经历',comparison:'对比',suggestion:'建议',strong:'较强',moderate:'中等',limited:'有限',public:'公开信息',self:'自身信息',mayor:'市长信息',
  observed:'实际观测',computed:'程序计算',inferred:'推测',fictionalized:'语言演绎',pending:'等待生成',running:'处理中',success:'已生成',failed:'失败',skipped:'原始事实',queued:'已排队',staging:'接收中',complete:'已完成',
  entity_directory:'基础目录',citizen_context:'市民背景',read_response:'按需刷新',names:'名称更新',events:'城市事件',grid:'环境格网',city:'城市指标',building:'建筑',citizen:'市民',household:'家庭',district:'行政区',road:'道路',transport:'公共交通',tenancy:'住户与租金',
  identity_at_detection:'发现时身份',author_snapshot_at_event:'事件时的作者档案',city_snapshot_at_event:'事件时的城市快照',unassociated_session:'独立采集会话',verified_save:'已确认存档',legacy:'旧版历史',
  unavailable:'不可用',expired:'已过期',quota_limited:'达到用量上限',invalid_output:'结果校验未通过',accumulating:'积累数据',observed_active:'发生中',completed:'已结束',flat:'持平基线',moving_average:'移动平均',damped_trend:'阻尼趋势'
});
Object.assign(enumLabels,{mixed:'混合用途',fire:'火灾',flood:'洪水',statistic_change:'指标变化'});
Object.assign(enumLabels,{sample_households:'家庭随机样本（非全城）',household_sample:'家庭抽样及成员',random_household:'随机抽样家庭',district_single:'行政区单户住宅池',homeless:'无固定住所家庭池',chirp_author:'微谈作者额外采集',watched:'市长关注',manual:'手动查看', 'household-v1':'按家庭分层抽样'});

export function labelFor(key) {
  if (key == null) return '数据项';
  const text = String(key);
  if (fieldLabels[text]) return fieldLabels[text];
  const [base, parameter] = text.split(':');
  const value = fieldLabels[base] || base.split(/[._-]/).filter(Boolean).map(part => {
    if (words[part]) return words[part];
    const spaced = part.replace(/([a-z])([A-Z])/g, '$1 $2').split(' ');
    return spaced.map(word => words[word.toLowerCase()] || word).join('');
  }).join(' · ');
  const translated = /[A-Za-z]/.test(value) ? '其他观测项目' : value || '数据项';
  return parameter == null ? translated : `${translated} · ${parameters[parameter] || (/^\d+$/.test(parameter) ? `分组 ${parameter}` : '其他分组')}`;
}

export function valueLabel(value, key = '') {
  if (value == null) return '暂无有效观测';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string') {
    if (enumLabels[value]) return enumLabels[value];
    if (['field','metricKey','metric_key','target'].includes(key)) return labelFor(value);
    if (key==='error' || key==='lastError') {
      if (/Unexpected end|Unterminated|JSON/.test(value)) return '模型结果格式不完整，可重试';
      if (/aborted|timeout/i.test(value)) return '请求超时，可稍后重试';
    }
    if (key === 'educationLevel') return ['未受教育','小学程度','中学程度','大学程度','高等教育'][Number(value)] || value;
    if (key === 'flags' || key === 'conditions') return value.split(',').map(v => enumLabels[v.trim()] || (/Bit\d/.test(v)?'游戏内部状态标记':labelFor(v.trim()))).filter((v,i,a)=>a.indexOf(v)===i).join('、');
    return value;
  }
  return value;
}

export function unitLabel(value) { return enumLabels[value] || (value&&!/[A-Za-z_]/.test(value)?value:'单位待确认'); }
export function periodLabel(value) { return enumLabels[value] || (value&&!/[A-Za-z_]/.test(value)?value:'统计周期待确认'); }
export function formatMetric(value, unit) { return value == null ? '暂无有效观测' : `${typeof value === 'number' ? value.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : value}${unit ? ` ${unitLabel(unit)}` : ''}`; }
export function metricLabel(key, parameter = '') { return labelFor(parameter ? `${key}:${parameter}` : key); }

export function simulationDate(date, calendar) {
  if (calendar?.year && calendar?.month) return `${calendar.year}年${calendar.month}月 · 模拟日 ${calendar.simulationDay}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { const d = new Date(`${date}T00:00:00Z`), start = new Date(`${date.slice(0,4)}-01-01T00:00:00Z`); return `${date.slice(0,4)}年 · 第 ${Math.round((d-start)/86400000)+1} 模拟日`; }
  return date || '日期待采集';
}

export function buildingName(name = {}) {
  if (name.customName) return name.customName;
  if (name.address) return name.address;
  const display = name.displayName || '';
  const separator = display.search(/[，,]/);
  if (separator >= 0 && /\d/.test(display.slice(separator + 1))) return display.slice(separator + 1).trim();
  return display || '建筑名称待采集';
}
