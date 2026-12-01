from swizzin import app, start_netperf_scheduler

start_netperf_scheduler()   # gunicorn (gunicorn.sh): each worker starts one; only one acts

if __name__ == "__main__":
    app.run()
