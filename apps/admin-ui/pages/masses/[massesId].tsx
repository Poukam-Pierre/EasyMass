import {
  DateRangeFilter,
  DEFAULT_PAGE_SIZE,
  dateRangeParams,
} from '@easy-messe/shared-ui';
import { Box, Button, TablePagination, Typography } from '@mui/material';
import { Dayjs } from 'dayjs';
import { useRouter } from 'next/router';
import { ReactNode, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { toast } from 'react-toastify';
import IntentionMassesTable, {
  MassIntentionRow,
} from '../../components/Masses/IntentionMassesTable';
import { withAdminLayout } from '../../components/withAdminLayout';
import api, { apiErrorMessage } from '../../lib/api';
import { downloadFile } from '../../lib/downloadFile';

/** GET /pricing/public: the fixed international prices, the same for
 * every mass whatever its parish price. */
interface PublicPricing {
  intlPrices: { EUR: number; USD: number };
  intlParishAmount: number;
}

export default function Historics() {
  const [intentions, setIntentions] = useState<MassIntentionRow[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(0);
  const [dateFrom, setDateFrom] = useState<Dayjs | null>(null);
  const [dateTo, setDateTo] = useState<Dayjs | null>(null);
  const [pricing, setPricing] = useState<PublicPricing | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const { formatMessage, formatNumber } = useIntl();
  const {
    query: { massesId },
  } = useRouter();

  useEffect(() => {
    api
      .get('/pricing/public')
      .then(({ data }) => setPricing(data))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (typeof massesId !== 'string') return;
    setIsLoading(true);
    api
      .get(`/masses/${massesId}/intentions/paginated`, {
        params: {
          page: page + 1,
          limit: DEFAULT_PAGE_SIZE,
          ...dateRangeParams(dateFrom, dateTo),
        },
      })
      .then(({ data }) => {
        setIntentions(data.data);
        setTotal(data.total);
      })
      .catch((error) =>
        toast.error(
          apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))
        )
      )
      .finally(() => setIsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [massesId, page, dateFrom, dateTo]);

  const handleClearFilters = () => {
    setPage(0);
    setDateFrom(null);
    setDateTo(null);
  };

  const handleDownloadAll = async () => {
    if (typeof massesId !== 'string') return;
    setIsDownloading(true);
    try {
      await downloadFile(
        `/masses/${massesId}/intentions/download`,
        `intentions-${massesId}.pdf`
      );
    } catch (error) {
      toast.error(
        apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' }))
      );
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <>
      <Box
        sx={{
          display: 'grid',
          rowGap: 5,
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            paddingBottom: '10px',
          }}
        >
          <Typography
            variant="h3"
            color="primary"
            sx={{
              paddingBottom: 0,
            }}
          >
            {formatMessage({ id: 'massIntention' })}
          </Typography>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              columnGap: 2,
              flexWrap: 'wrap',
            }}
          >
            <DateRangeFilter
              from={dateFrom}
              to={dateTo}
              onFromChange={(value) => {
                setPage(0);
                setDateFrom(value);
              }}
              onToChange={(value) => {
                setPage(0);
                setDateTo(value);
              }}
              onClear={handleClearFilters}
            />
            <Button
              variant="contained"
              onClick={handleDownloadAll}
              disabled={isDownloading || total === 0}
            >
              {formatMessage({
                id: isDownloading ? 'processing' : 'downloadAll',
              })}
            </Button>
          </Box>
        </Box>
      </Box>
      {isLoading ? (
        <Typography variant="body2" sx={{ color: 'var(--body)' }}>
          {formatMessage({ id: 'loading' })}
        </Typography>
      ) : (
        <>
          <IntentionMassesTable intentions={intentions} />
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_, newPage) => setPage(newPage)}
            rowsPerPage={DEFAULT_PAGE_SIZE}
            rowsPerPageOptions={[DEFAULT_PAGE_SIZE]}
          />

          {pricing && (
            <Box sx={{ marginTop: 5 }}>
              <Typography variant="h4">
                {formatMessage({ id: 'internationalOrders' })}
              </Typography>
              <Typography variant="body2">
                {formatMessage(
                  { id: 'internationalOrdersLine' },
                  {
                    eur: formatNumber(pricing.intlPrices.EUR, {
                      style: 'currency',
                      currency: 'eur',
                    }),
                    usd: formatNumber(pricing.intlPrices.USD, {
                      style: 'currency',
                      currency: 'usd',
                    }),
                    parishAmount: formatNumber(pricing.intlParishAmount, {
                      style: 'currency',
                      currency: 'xaf',
                      maximumFractionDigits: 0,
                    }),
                  }
                )}
              </Typography>
            </Box>
          )}
        </>
      )}
    </>
  );
}

Historics.getLayout = function getLayout(page: ReactNode) {
  return withAdminLayout(page);
};
