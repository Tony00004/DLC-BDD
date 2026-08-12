// ─── Moteur de chaîne de traitement configurable (port serveur) ──────────────
// Port CommonJS, allégé (comptage uniquement, pas de libellés/couleurs), du
// module src/utils/workflow.js de dlc-app. Garde le backend synchronisé avec
// le Setting "workflowConfig" modifiable par l'administrateur — voir
// AdminWorkflowTab.jsx côté frontend.

const DEFAULT_WORKFLOW_CONFIG = {
  achat: {
    approvalStages: [
      { id: "acceptee",  role: "A" },
      { id: "acceptee2", role: "A2" },
      { id: "validee",   role: "B" },
    ],
  },
  activite: {
    approvalStages: [
      { id: "acceptee", role: "A" },
      { id: "validee",  role: "B" },
    ],
  },
  requisition: {
    approvalStages: [
      { id: "validee", role: "B" },
    ],
  },
};

function getCreationStatus(type) {
  return type === "requisition" ? "acceptee" : "soumise";
}

function getTypeConfig(type, workflowConfig) {
  return (workflowConfig && workflowConfig[type]) || DEFAULT_WORKFLOW_CONFIG[type];
}

function getApprovalStages(type, workflowConfig) {
  const cfg = getTypeConfig(type, workflowConfig);
  return Array.isArray(cfg.approvalStages) ? cfg.approvalStages : [];
}

function statusBeforeStage(type, stageIndex, workflowConfig) {
  const stages = getApprovalStages(type, workflowConfig);
  return stageIndex === 0 ? getCreationStatus(type) : stages[stageIndex - 1].id;
}

function getFinalApprovalStatus(type, workflowConfig) {
  const stages = getApprovalStages(type, workflowConfig);
  return stages.length > 0 ? stages[stages.length - 1].id : getCreationStatus(type);
}

function getAvailableAdvance(type, status, userRoles, workflowConfig) {
  const stages = getApprovalStages(type, workflowConfig);
  for (let i = 0; i < stages.length; i++) {
    if (status === statusBeforeStage(type, i, workflowConfig)) {
      if ((userRoles || []).includes(stages[i].role)) return { stage: stages[i], index: i };
      return null;
    }
  }
  return null;
}

function isPendingForRole(request, role, workflowConfig) {
  return !!getAvailableAdvance(request.type, request.status, [role], workflowConfig);
}

function isAtFinalProcessing(type, status, workflowConfig) {
  if (type === "requisition") return false;
  const final = getFinalApprovalStatus(type, workflowConfig);
  return status === final || status === "commandee" || status === "partiellement_traitee";
}

function isPendingC1(request, workflowConfig) {
  return ["achat", "activite"].includes(request.type) && isAtFinalProcessing(request.type, request.status, workflowConfig);
}
function isPendingC2(request, workflowConfig) {
  return (request.type === "achat" && isAtFinalProcessing("achat", request.status, workflowConfig))
      || (request.type === "requisition" && request.status === "validee_C2");
}
function isPendingC3(request) {
  return request.type === "requisition" && request.status === "validee_C3";
}

module.exports = {
  DEFAULT_WORKFLOW_CONFIG,
  getApprovalStages,
  isPendingForRole,
  isPendingC1,
  isPendingC2,
  isPendingC3,
};
