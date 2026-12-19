PRAGMA foreign_keys = ON;

-- 升级默认表单标题以涵盖企业侧产品征集与医院侧临床需求调研，保留管理员自定义标题与运行态配置
UPDATE collection_config
SET title = CASE
      WHEN title IN ('高端医疗装备产品征集', '仪器仪表及智能检测装备企业产品信息征集表') OR trim(title) = ''
      THEN '高端医疗装备征集与需求调研'
      ELSE title
    END
WHERE id = 1;
