import { CaseDefinition, EvidenceDerivative, EvidenceSummary } from "@detectives/contracts";

function buildAssetUrlPath(caseId: string, evidenceId: string): string {
  return `/v1/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evidenceId)}/media/asset`;
}

function buildDerivativeUrlPath(caseId: string, evidenceId: string, kind: string): string {
  return `/v1/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evidenceId)}/media/derivatives/${encodeURIComponent(kind)}`;
}

function attachDerivativeUrl(
  caseId: string,
  evidenceId: string,
  derivative: EvidenceDerivative,
): EvidenceDerivative {
  if (!derivative.asset) {
    return derivative;
  }

  return {
    ...derivative,
    asset: {
      ...derivative.asset,
      urlPath: derivative.asset.urlPath ?? buildDerivativeUrlPath(caseId, evidenceId, derivative.kind),
    },
  };
}

export function attachEvidenceMediaUrls(caseId: string, evidence: EvidenceSummary): EvidenceSummary {
  if (!evidence.media) {
    return evidence;
  }

  return {
    ...evidence,
    media: {
      ...evidence.media,
      ...(evidence.media.asset
        ? {
            asset: {
              ...evidence.media.asset,
              urlPath: evidence.media.asset.urlPath ?? buildAssetUrlPath(caseId, evidence.id),
            },
          }
        : {}),
      derivatives: evidence.media.derivatives.map((entry) => attachDerivativeUrl(caseId, evidence.id, entry)),
    },
  };
}

export function attachCaseMediaUrls(caseDefinition: CaseDefinition): CaseDefinition {
  return {
    ...caseDefinition,
    evidence: caseDefinition.evidence.map((entry) =>
      attachEvidenceMediaUrls(caseDefinition.summary.id, entry),
    ),
  };
}
