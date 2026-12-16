import { Box, Button, Paper, TextField, Typography } from '@mui/material';
import { extractApiErrorKey } from '@easy-messe/libs/utils';
import { useFormik } from 'formik';
import { ReactNode, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { toast } from 'react-toastify';
import * as yup from 'yup';
import { withAdminLayout } from '../../components/withAdminLayout';
import CashoutGridEditor from '../../components/Pricing/CashoutGridEditor';
import api, { apiErrorMessage } from '../../lib/api';

/** The checkout pricing rules (GET/PATCH /pricing), one set for the whole
 * platform. Field names match the backend's PricingSettings. */
interface PricingSettings {
  localFeePct: number;
  localMinFee: number;
  localMinFeeBelow: number;
  intlParishAmount: number;
  intlPriceEur: number;
  intlPriceUsd: number;
  intlCapEur: number;
  intlCapUsd: number;
  minWithdrawal: number;
  updatedAt?: string;
}

const KNOWN_ERROR_KEYS = new Set(['invalidPricingSettings']);

const LOCAL_FIELDS = [
  'localFeePct',
  'localMinFee',
  'localMinFeeBelow',
] as const;
const INTL_FIELDS = [
  'intlPriceEur',
  'intlPriceUsd',
  'intlParishAmount',
  'intlCapEur',
  'intlCapUsd',
] as const;

export default function MassPricing() {
  const { formatMessage, formatNumber, formatDate } = useIntl();
  const [settings, setSettings] = useState<PricingSettings | null>(null);

  const loadSettings = () => {
    api
      .get('/pricing')
      .then(({ data }) => setSettings(data))
      .catch((error) =>
        toast.error(
          apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))
        )
      );
  };

  useEffect(loadSettings, []); // eslint-disable-line react-hooks/exhaustive-deps

  const positive = yup
    .number()
    .typeError(formatMessage({ id: 'numberChecked' }))
    .min(0, formatMessage({ id: 'numberChecked' }))
    .required();
  const { handleChange, handleSubmit, errors, touched, values, isSubmitting } =
    useFormik({
      enableReinitialize: true,
      initialValues: {
        localFeePct: settings?.localFeePct ?? 0,
        localMinFee: settings?.localMinFee ?? 0,
        localMinFeeBelow: settings?.localMinFeeBelow ?? 0,
        intlParishAmount: settings?.intlParishAmount ?? 0,
        intlPriceEur: settings?.intlPriceEur ?? 0,
        intlPriceUsd: settings?.intlPriceUsd ?? 0,
        intlCapEur: settings?.intlCapEur ?? 0,
        intlCapUsd: settings?.intlCapUsd ?? 0,
        minWithdrawal: settings?.minWithdrawal ?? 0,
      },
      validationSchema: yup.object().shape({
        localFeePct: positive,
        localMinFee: positive,
        localMinFeeBelow: positive,
        intlParishAmount: positive,
        intlCapEur: positive,
        intlCapUsd: positive,
        minWithdrawal: positive,
        intlPriceEur: positive.max(
          yup.ref('intlCapEur'),
          formatMessage({ id: 'priceAboveCap' })
        ),
        intlPriceUsd: positive.max(
          yup.ref('intlCapUsd'),
          formatMessage({ id: 'priceAboveCap' })
        ),
      }),
      onSubmit: async (formValues) => {
        try {
          const { data } = await api.patch('/pricing', formValues);
          setSettings(data);
          toast.success(formatMessage({ id: 'saved' }));
        } catch (error) {
          const key = extractApiErrorKey(error, KNOWN_ERROR_KEYS);
          toast.error(
            key
              ? formatMessage({ id: key })
              : apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' }))
          );
        }
      },
    });

  if (!settings) {
    return (
      <Typography sx={{ color: 'var(--body)' }}>
        {formatMessage({ id: 'loading' })}
      </Typography>
    );
  }

  const field = (name: keyof typeof values) => (
    <TextField
      key={name}
      name={name}
      type="number"
      size="small"
      label={formatMessage({ id: `${name}Label` })}
      value={values[name]}
      onChange={handleChange}
      error={!!(errors[name] && touched[name])}
      helperText={touched[name] && errors[name]}
      inputProps={{ step: '0.01' }}
    />
  );

  // Live examples of what the current form values charge.
  const localFee = (price: number) =>
    price < values.localMinFeeBelow
      ? Math.max((price * values.localFeePct) / 100, values.localMinFee)
      : (price * values.localFeePct) / 100;
  const xaf = (amount: number) =>
    formatNumber(amount, {
      style: 'currency',
      currency: 'xaf',
      maximumFractionDigits: 0,
    });

  return (
    <Box sx={{ display: 'grid', rowGap: '20px', maxWidth: '720px' }}>
      <Box
        component="form"
        onSubmit={handleSubmit}
        sx={{ display: 'grid', rowGap: '20px' }}
      >
        <Box>
          <Typography variant="h3" color="primary">
            {formatMessage({ id: 'massPricing' })}
          </Typography>
          {settings.updatedAt && (
            <Typography variant="body2" sx={{ color: 'var(--body)' }}>
              {formatMessage({ id: 'lastUpdated' })}:{' '}
              {formatDate(settings.updatedAt, {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
            </Typography>
          )}
        </Box>

        <Paper sx={{ padding: 3, display: 'grid', rowGap: 2 }}>
          <Typography variant="h4">
            {formatMessage({ id: 'pricingLocalTitle' })}
          </Typography>
          <Typography variant="body2" sx={{ color: 'var(--body)' }}>
            {formatMessage({ id: 'pricingLocalHelp' })}
          </Typography>
          {LOCAL_FIELDS.map(field)}
        </Paper>

        <Paper sx={{ padding: 3, display: 'grid', rowGap: 2 }}>
          <Typography variant="h4">
            {formatMessage({ id: 'pricingIntlTitle' })}
          </Typography>
          <Typography variant="body2" sx={{ color: 'var(--body)' }}>
            {formatMessage({ id: 'pricingIntlHelp' })}
          </Typography>
          {INTL_FIELDS.map(field)}
        </Paper>

        <Paper sx={{ padding: 3, display: 'grid', rowGap: 2 }}>
          <Typography variant="h4">
            {formatMessage({ id: 'pricingWithdrawalsTitle' })}
          </Typography>
          <Typography variant="body2" sx={{ color: 'var(--body)' }}>
            {formatMessage({ id: 'pricingWithdrawalsHelp' })}
          </Typography>
          {field('minWithdrawal')}
        </Paper>

        <Box>
          <Button variant="contained" type="submit" disabled={isSubmitting}>
            {formatMessage({ id: isSubmitting ? 'processing' : 'save' })}
          </Button>
        </Box>
      </Box>
      <CashoutGridEditor />
    </Box>
  );
}

MassPricing.getLayout = function getLayout(page: ReactNode) {
  return withAdminLayout(page);
};
