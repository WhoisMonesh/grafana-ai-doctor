import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

export const getDoctorSharedStyles = (theme: GrafanaTheme2) => ({
  pageContainer: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(2)};
    max-width: 1600px;
  `,
  card: css`
    background: ${theme.colors.background.secondary};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(2)};
    box-shadow: ${theme.shadows.z1};
    transition: border-color 0.15s ease;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: normal;
  `,
  cardHeader: css`
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: ${theme.spacing(1.5)};
    margin-bottom: ${theme.spacing(1.5)};
    padding-bottom: ${theme.spacing(1)};
    border-bottom: 1px solid ${theme.colors.border.weak};
    flex-wrap: wrap;
  `,
  grid2: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
    gap: ${theme.spacing(2)};
  `,
  grid4: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: ${theme.spacing(1.5)};
  `,
  statCard: css`
    background: ${theme.colors.background.secondary};
    border: 1px solid ${theme.colors.border.weak};
    border-left: 3px solid ${theme.colors.primary.main};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(1.75)};
    box-shadow: ${theme.shadows.z1};
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
  `,
  statValue: css`
    font-size: ${theme.typography.h2.fontSize};
    font-weight: ${theme.typography.fontWeightBold};
    line-height: 1.2;
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  codeBox: css`
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(1.25)};
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
    white-space: pre-wrap;
    word-break: break-word;
    margin: 0;
  `,
  toolbarRow: css`
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: ${theme.spacing(1.5)};
  `,
  listReset: css`
    margin: 0;
    padding-left: ${theme.spacing(2.25)};
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
  `,
});
