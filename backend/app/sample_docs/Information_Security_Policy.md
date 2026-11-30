# Halcyon Robotics Information Security Policy

Sample document. Halcyon Robotics is a fictional company created for the Recall demo.

Version 3.2. Owner: Security & IT. Approved by the Chief Technology Officer on June 12, 2026. Review cycle: annual.

## 1. Purpose and Scope

This policy sets the minimum security requirements for all Halcyon employees, contractors and third-party vendors that access Halcyon systems or data. It applies to production robotics fleet data, customer telemetry, source code and corporate systems.

## 2. Data Classification

All data is classified into one of four levels:

- **Public**: approved for external release.
- **Internal**: default for business information. Must not leave Halcyon systems.
- **Confidential**: customer data, fleet telemetry, financial records and source code. Encrypted at rest and in transit.
- **Restricted**: credentials, encryption keys and personal data of employees. Access limited to named individuals and logged.

## 3. Access Control

Access follows the principle of least privilege. Multi-factor authentication (MFA) is mandatory for every system that supports it, and hardware security keys are required for administrators of production infrastructure. Access rights are reviewed quarterly by system owners. Accounts of departing staff must be disabled within four (4) hours of their last working day.

## 4. Network Access Control (NAC)

Network Access Control (NAC) restricts which devices may connect to Halcyon networks. Before a device is granted access, NAC verifies that it is a company-managed device, that its disk encryption is enabled and that its operating system and endpoint protection are up to date. Devices that fail these checks are placed on a quarantine network with internet-only access until remediated. Personal devices may only use the guest network. Factory-floor robotics controllers are placed on a segmented operational-technology network that cannot be reached from the corporate network.

## 5. Vendor and Third-Party Risk

Vendors that store or process Confidential or Restricted data must:

1. Hold a current SOC 2 Type II report or ISO 27001 certification.
2. Notify Halcyon of any security breach affecting Halcyon data within twenty-four (24) hours of discovery.
3. Store Halcyon data only in approved regions (United States and European Union).
4. Delete or return Halcyon data within thirty (30) days of contract termination.

Contracts that cannot meet these requirements need a documented risk exception approved by the CTO, reviewed every six months.

## 6. Incident Response

Security incidents are classified by severity:

- **SEV-1**: confirmed breach of Confidential or Restricted data, or an outage of the production fleet. The incident commander is paged immediately and executive leadership is informed within one (1) hour.
- **SEV-2**: suspected breach or a significant degradation. Response begins within four (4) hours.
- **SEV-3**: minor issues with no data exposure. Handled within two (2) business days.

When personal data is involved, the Legal team determines regulatory notification obligations. Where GDPR applies, the relevant supervisory authority must be notified within seventy-two (72) hours of becoming aware of the breach. Affected customers are notified without undue delay once the scope is understood.

## 7. Business Continuity

Production databases are backed up every six hours, and backups are retained for thirty-five (35) days. The recovery time objective (RTO) for the fleet management platform is four (4) hours and the recovery point objective (RPO) is one (1) hour. Disaster recovery tests run twice a year.

## 8. Exceptions and Enforcement

Exceptions to this policy require written approval from the CTO and must include compensating controls. Violations may result in disciplinary action up to and including termination of employment or contract.
